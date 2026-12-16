import base64
import binascii
import json
import os
from typing import Literal
from uuid import UUID
from urllib.parse import urlsplit

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.staticfiles import StaticFiles
from psycopg.rows import dict_row
from pydantic import BaseModel, Field

from .ai_calendar import EVENTS_SQL, ai_calendar_router, ensure_mytime_calendar
from .db import get_conn
from .email_mfa import (EmailCode, eligible_email_session, email_mfa_configured,
                        email_verified, send_email_code, verify_email_code)
from .importer import fetch_ics, normalize_url, parse_events
from .personalization import ReminderMinutes, personalization_router
from .reminders import reminder_lifespan
from .witnesses import witnesses_router

app = FastAPI(lifespan=reminder_lifespan)

# Will use supabase for auth. Data will be unaffected
def supabase_config():
    url = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
    anon_key = os.environ.get("SUPABASE_ANON_KEY", "").strip()
    if not url or not anon_key:
        raise HTTPException(
            status_code=503,
            detail="Supabase is not configured on the server.",
        )
    parsed_url = urlsplit(url)
    if (
        parsed_url.scheme not in ("http", "https")
        or not parsed_url.netloc
        or parsed_url.path not in ("", "/")
        or parsed_url.query
        or parsed_url.fragment
    ):
        raise HTTPException(
            status_code=503,
        )
    return url, anon_key


def validated_session(authorization: str | None = Header(default=None)) -> tuple[dict, dict]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Please sign in.")

    access_token = authorization.partition(" ")[2]
    url, anon_key = supabase_config()
    try:
        response = httpx.get(
            f"{url}/auth/v1/user",
            headers={
                "apikey": anon_key,
                "Authorization": authorization,
            },
            timeout=5,
        )
    except httpx.RequestError as error:
        raise HTTPException(
            status_code=503,
            detail="Could not reach Supabase Auth.",
        ) from error

    if response.status_code in (401, 403):
        raise HTTPException(status_code=401, detail="Your session is invalid or expired.")
    if response.status_code != 200:
        raise HTTPException(status_code=503, detail="Supabase Auth could not verify your session.")

    # Supabase Auth validated this exact token above; read its signed assurance claim.
    token_parts = access_token.split(".")
    try:
        if len(token_parts) != 3:
            raise ValueError("Invalid JWT.")
        payload = token_parts[1]
        payload += "=" * (-len(payload) % 4)
        claims = json.loads(base64.b64decode(payload, altchars=b"-_", validate=True))
    except (ValueError, UnicodeDecodeError, binascii.Error) as error:
        raise HTTPException(status_code=401, detail="Your session token is invalid.") from error
    if not isinstance(claims, dict):
        raise HTTPException(status_code=401, detail="Your session token is invalid.")
    try:
        user = response.json()
        UUID(user["id"])
    except (KeyError, TypeError, ValueError) as error:
        raise HTTPException(status_code=401, detail="Supabase returned an invalid user.") from error
    return claims, user


def authenticated_user(session: tuple[dict, dict] = Depends(validated_session)) -> UUID:
    claims, user = session
    if claims.get("aal") != "aal2" and not email_verified(claims, user):
        raise HTTPException(
            status_code=403,
            detail="Complete multi-factor authentication to continue.",
        )

    return UUID(user["id"])


@app.get("/api/mfa/status")
def mfa_status(session: tuple[dict, dict] = Depends(validated_session)):
    claims, user = session
    configured = email_mfa_configured(user)
    preferred = (user.get("user_metadata") or {}).get("mytime_mfa_method")
    return {
        "verified": claims.get("aal") == "aal2" or email_verified(claims, user),
        "email_configured": configured,
        "email_available": configured and eligible_email_session(claims, user) is not None,
        "preferred_method": "email" if preferred == "email" and configured else "totp",
    }


@app.post("/api/mfa/email/send")
def email_mfa_send(session: tuple[dict, dict] = Depends(validated_session)):
    send_email_code(*session)
    return {"sent": True}


@app.post("/api/mfa/email/verify")
def email_mfa_verify(request: EmailCode, session: tuple[dict, dict] = Depends(validated_session)):
    verify_email_code(*session, request.code)
    return {"verified": True}


class ImportRequest(BaseModel):
    url: str


class TrashSelection(BaseModel):
    event_ids: list[UUID]


class EventLabelSelection(BaseModel):
    label_ids: set[UUID] = Field(max_length=1)


class EventCompletionSelection(BaseModel):
    completion_status: Literal["pending", "in_progress", "completed"]


class EventPrioritySelection(BaseModel):
    priority_score: int | None = Field(default=None, ge=0)


@app.get("/api/health")
def health():
    with get_conn() as conn:
        row = conn.execute("select now()").fetchone()
    return {"ok": True, "db_time": row[0].isoformat()}


@app.get("/api/config")
def public_config():
    url, anon_key = supabase_config()
    # returns following for FE to use for auth
    return {"supabase_url": url, "supabase_anon_key": anon_key}


@app.post("/api/import")
def import_calendar(req: ImportRequest, user_id: UUID = Depends(authenticated_user)):
    #Download and parse through the related info on events, dates, etc
    try:
        url = normalize_url(req.url)
        name, events = parse_events(fetch_ics(url))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except httpx.HTTPError as e:
        raise HTTPException(
            status_code=400,
            detail=f"Could not download that link ({e.__class__.__name__}).",
        )

    # Stores events in the db
    rows = [
        (e["uid"], e["title"], e["start_utc"], e["end_utc"], e["all_day"], e["location"])
        for e in events
    ]
    with get_conn() as conn:
        # needs this to decode the calendar_id and use that to reference to avoid scedules with
        # same name. could be simpler/easier with unique id for name refence.
        conn.execute(
            "SELECT pg_advisory_xact_lock(hashtext('calendar-source-name-allocation'))"
        )
        existing_names = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM imported_calendar_sources WHERE user_id = %s",
                (user_id,),
            ).fetchall()
        }
        unique_name = name
        dupe = 1
        while unique_name in existing_names:
            unique_name = f"{name} {dupe}"
            dupe += 1

        source_id = conn.execute(
            """
            insert into imported_calendar_sources (user_id, name, ics_url)
            values (%s, %s, %s)
            returning calendar_id
            """,
            (user_id, unique_name, url),
        ).fetchone()[0]

        with conn.cursor() as cur:
            cur.executemany(
                """
                insert into imported_events
                    (source_id, uid, title, start_utc, end_utc, all_day, location)
                values (%s, %s, %s, %s, %s, %s, %s)
                on conflict do nothing
                """,
                [(source_id, *r) for r in rows],
            )

    return {"calendar": unique_name, "imported": len(events)}


@app.get("/api/calendars")
def list_calendars(include_personal: bool = False, user_id: UUID = Depends(authenticated_user)):
    with get_conn() as conn:
        if include_personal:
            ensure_mytime_calendar(conn, user_id)
        rows = conn.execute(
            """
            select calendar_id, name, created_at, true as imported
            from imported_calendar_sources where user_id = %s
            union all
            select calendar_id, name, created_at, false
            from calendars where user_id = %s and %s
            order by created_at desc
            """,
            (user_id, user_id, include_personal),
        ).fetchall()
    return [
        {
            "source_id": str(row[0]),
            "name": row[1],
            "imported_at": row[2].isoformat(),
            "imported": row[3],
        }
        for row in rows
    ]


@app.get("/api/events")
def list_events(include_personal: bool = False, user_id: UUID = Depends(authenticated_user)):
    with get_conn() as conn, conn.cursor(row_factory=dict_row) as cursor:
        # Keep the existing imported feed size while also returning saved app events.
        return cursor.execute(
            f"""
            with schedule as ({EVENTS_SQL}),
                 imported_feed as (
                     select * from schedule where trashed_at is null and imported
                     order by start, imported_at desc limit 500
                 ),
                 visible as (
                     select * from imported_feed
                     union all
                     select * from schedule where trashed_at is null and not imported and %s
                 )
            select visible.source_id, visible.event_id, visible.title, visible.start,
                   visible."end", visible.all_day, visible.location, visible.calendar,
                   visible.imported_at, visible.imported, visible.completion_status,
                   visible.reminder_minutes,
                   coalesce(imported_event.reminder_disabled, app_event.reminder_disabled)
                       as reminder_disabled,
                   case when visible.imported then imported_event.priority_score
                        else app_event.priority_score end as priority_score
            from visible
            left join calendar_events app_event
              on app_event.event_id = visible.event_id
             and app_event.user_id = %s
             and not visible.imported
            left join imported_events imported_event
              on imported_event.event_id = visible.event_id
             and imported_event.source_id = visible.source_id
             and visible.imported
            order by visible.start, visible.imported_at desc
            """,
            (user_id, user_id, include_personal, user_id),
        ).fetchall()


class EventReminder(BaseModel, extra="forbid"):
    reminder_minutes: ReminderMinutes | None
    reminder_disabled: bool = False


@app.patch("/api/events/{event_id}", status_code=204)
def update_event(
    event_id: UUID, change: EventReminder, user_id: UUID = Depends(authenticated_user)
):
    assignment = "reminder_minutes = %s, reminder_disabled = %s"
    with get_conn() as conn:
        params = (None if change.reminder_disabled else change.reminder_minutes,
                  change.reminder_disabled, event_id, user_id)
        result = conn.execute(
            f"""update imported_events e set {assignment}
                from imported_calendar_sources s
                where e.event_id = %s and s.user_id = %s
                  and s.calendar_id = e.source_id and e.trashed_at is null""",
            params,
        )
        if not result.rowcount:
            result = conn.execute(
                f"""update calendar_events set {assignment}
                    where event_id = %s and user_id = %s and trashed_at is null""",
                params,
            )
        if not result.rowcount:
            raise HTTPException(status_code=404, detail="This event is no longer on the calendar.")


@app.get("/api/calendar-labels")
def calendar_labels(user_id: UUID = Depends(authenticated_user)):
    with get_conn() as conn:
        conn.execute("set transaction isolation level repeatable read read only")
        labels = conn.execute(
            """select label_id, name, notes, color from calendar_labels
               where user_id = %s order by lower(name), label_id""",
            (user_id,),
        ).fetchall()
        assignments = conn.execute(
            """select assignment.event_id, array_agg(assignment.label_id order by assignment.label_id)
               from imported_event_labels assignment
               join imported_events event on event.event_id = assignment.event_id
               where assignment.user_id = %s and event.trashed_at is null
               group by assignment.event_id
               union all
               select assignment.event_id, array_agg(assignment.label_id order by assignment.label_id)
               from calendar_event_labels assignment
               join calendar_events event using (user_id, event_id)
               where assignment.user_id = %s and event.trashed_at is null
               group by assignment.event_id""",
            (user_id, user_id),
        ).fetchall()
    return {
        "labels": [
            {"label_id": label_id, "name": name, "notes": notes, "color": color}
            for label_id, name, notes, color in labels
        ],
        "assignments": {str(event_id): label_ids for event_id, label_ids in assignments},
    }


@app.put("/api/events/{event_id}/completion")
def save_event_completion(
    event_id: UUID,
    selection: EventCompletionSelection,
    user_id: UUID = Depends(authenticated_user),
):
    with get_conn() as conn:
        updated = conn.execute(
            """
            update imported_events event
            set completion_status = %s
            where event.event_id = %s
              and event.trashed_at is null
              and exists (
                  select 1 from imported_calendar_sources source
                  where source.calendar_id = event.source_id and source.user_id = %s
              )
            returning completion_status
            """,
            (selection.completion_status, event_id, user_id),
        ).fetchone()
        if updated is None:
            updated = conn.execute(
                """
                update calendar_events
                set completion_status = %s
                where event_id = %s and user_id = %s and trashed_at is null
                returning completion_status
                """,
                (selection.completion_status, event_id, user_id),
            ).fetchone()
        if updated is None:
            raise HTTPException(status_code=404, detail="Event unavailable.")
    return {"completion_status": updated[0]}


@app.put("/api/events/{event_id}/priority")
def save_event_priority(
    event_id: UUID,
    selection: EventPrioritySelection,
    user_id: UUID = Depends(authenticated_user),
):
    with get_conn() as conn:
        updated = conn.execute(
            """
            update imported_events event
            set priority_score = %s
            where event.event_id = %s
              and event.trashed_at is null
              and exists (
                  select 1 from imported_calendar_sources source
                  where source.calendar_id = event.source_id and source.user_id = %s
              )
            returning priority_score
            """,
            (selection.priority_score, event_id, user_id),
        ).fetchone()
        if updated is None:
            updated = conn.execute(
                """
                update calendar_events
                set priority_score = %s
                where event_id = %s and user_id = %s and trashed_at is null
                returning priority_score
                """,
                (selection.priority_score, event_id, user_id),
            ).fetchone()
        if updated is None:
            raise HTTPException(status_code=404, detail="Event unavailable.")
    return {"priority_score": updated[0]}


@app.put("/api/events/{event_id}/labels", status_code=204)
def save_event_labels(
    event_id: UUID, selection: EventLabelSelection, user_id: UUID = Depends(authenticated_user)
):
    with get_conn() as conn, conn.cursor() as cursor:
        event = cursor.execute(
            """select event.source_id from imported_events event
               join imported_calendar_sources source on source.calendar_id = event.source_id
               where event.event_id = %s and source.user_id = %s and event.trashed_at is null
               for update of event""",
            (event_id, user_id),
        ).fetchone()
        if event is None and cursor.execute(
            """select event_id from calendar_events
               where event_id = %s and user_id = %s and trashed_at is null for update""",
            (event_id, user_id),
        ).fetchone() is None:
            raise HTTPException(status_code=404, detail="Event unavailable.")
        label_ids = sorted(selection.label_ids)
        owned_labels = cursor.execute(
            """select label_id from calendar_labels
               where user_id = %s and label_id = any(%s::uuid[])
               order by label_id for key share""",
            (user_id, label_ids),
        ).fetchall()
        if len(owned_labels) != len(label_ids):
            raise HTTPException(status_code=404, detail="One or more labels are unavailable.")
        if event is None:
            cursor.execute(
                "delete from calendar_event_labels where event_id = %s and user_id = %s",
                (event_id, user_id),
            )
            cursor.executemany(
                "insert into calendar_event_labels (event_id, user_id, label_id) values (%s, %s, %s)",
                [(event_id, user_id, label_id) for label_id in label_ids],
            )
        else:
            cursor.execute(
                "delete from imported_event_labels where event_id = %s and user_id = %s",
                (event_id, user_id),
            )
            cursor.executemany(
                """insert into imported_event_labels (event_id, source_id, user_id, label_id)
                   values (%s, %s, %s, %s)""",
                [(event_id, event[0], user_id, label_id) for label_id in label_ids],
            )


@app.post("/api/events/{event_id}/trash")
def trash_event(event_id: UUID, user_id: UUID = Depends(authenticated_user)):
    with get_conn() as conn:
        result = conn.execute(
            """
            update imported_events
            set trashed_at = now()
            where event_id = %s and trashed_at is null
              and exists (
                  select 1 from imported_calendar_sources s
                  where s.calendar_id = imported_events.source_id and s.user_id = %s
              )
            """,
            (event_id, user_id),
        )
        if not result.rowcount:
            result = conn.execute(
                """update calendar_events set trashed_at = now()
                   where event_id = %s and user_id = %s and trashed_at is null""",
                (event_id, user_id),
            )
            if not result.rowcount:
                raise HTTPException(status_code=404, detail="This event is no longer on the calendar.")
    return {"trashed": True}


@app.get("/api/trash")
def list_trash(user_id: UUID = Depends(authenticated_user)):
    with get_conn() as conn:
        conn.execute(
            """
            delete from imported_events
            where trashed_at <= now() - interval '336 hours'
              and exists (
                  select 1 from imported_calendar_sources s
                  where s.calendar_id = imported_events.source_id and s.user_id = %s
              )
            """,
            (user_id,),
        )
        conn.execute(
            """delete from calendar_events
               where user_id = %s and trashed_at <= now() - interval '336 hours'""",
            (user_id,),
        )
        rows = conn.execute(
            f"""
            select event_id, title, calendar, trashed_at, trashed_at + interval '336 hours'
            from ({EVENTS_SQL}) schedule
            where trashed_at > now() - interval '336 hours'
            order by trashed_at desc, event_id
            """,
            (user_id, user_id),
        ).fetchall()
    return [
        {
            "event_id": str(event_id),
            "title": title,
            "calendar": calendar,
            "trashed_at": trashed_at.isoformat(),
            "expires_at": expires_at.isoformat(),
        }
        for event_id, title, calendar, trashed_at, expires_at in rows
    ]


@app.post("/api/trash/restore")
def restore_events(
    selection: TrashSelection,
    user_id: UUID = Depends(authenticated_user),
):
    with get_conn() as conn:
        result = conn.execute(
            """
            update imported_events
            set trashed_at = null
            where event_id = any(%s::uuid[])
              and trashed_at > now() - interval '336 hours'
              and exists (
                  select 1 from imported_calendar_sources s
                  where s.calendar_id = imported_events.source_id and s.user_id = %s
              )
            """,
            (selection.event_ids, user_id),
        )
        personal = conn.execute(
            """update calendar_events set trashed_at = null
                   where event_id = any(%s::uuid[]) and user_id = %s
                     and trashed_at > now() - interval '336 hours'""",
            (selection.event_ids, user_id),
        )
        return {"restored": result.rowcount + personal.rowcount}


@app.post("/api/trash/delete")
def delete_trashed_events(
    selection: TrashSelection,
    user_id: UUID = Depends(authenticated_user),
):
    with get_conn() as conn:
        result = conn.execute(
            """
            delete from imported_events e
            using imported_calendar_sources s
            where e.source_id = s.calendar_id
              and e.event_id = any(%s::uuid[])
              and e.trashed_at is not null
              and s.user_id = %s
            """,
            (selection.event_ids, user_id),
        )
        personal = conn.execute(
            """delete from calendar_events
                   where event_id = any(%s::uuid[]) and user_id = %s and trashed_at is not null""",
            (selection.event_ids, user_id),
        )
        return {"deleted": result.rowcount + personal.rowcount}


@app.delete("/api/trash")
def empty_trash(user_id: UUID = Depends(authenticated_user)):
    with get_conn() as conn:
        result = conn.execute(
            """
            delete from imported_events e
            using imported_calendar_sources s
            where e.source_id = s.calendar_id
              and e.trashed_at is not null
              and s.user_id = %s
            """,
            (user_id,),
        )
        personal = conn.execute(
            """delete from calendar_events where user_id = %s and trashed_at is not null""",
            (user_id,),
        )
        return {"deleted": result.rowcount + personal.rowcount}


app.include_router(personalization_router(authenticated_user))
app.include_router(ai_calendar_router(authenticated_user))
app.include_router(witnesses_router(authenticated_user))

class FrontendFiles(StaticFiles):
    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        # Keep the page and its session checks in sync across deployments.
        if path == "." or path.endswith((".html", ".js")):
            response.headers["Cache-Control"] = "no-cache"
        return response


# Must come last so it doesn't shadow the /api routes
app.mount("/", FrontendFiles(directory="frontend", html=True), name="frontend")
