import base64
import binascii
import json
import os
from uuid import UUID
from urllib.parse import urlsplit

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .db import get_conn
from .importer import fetch_ics, normalize_url, parse_events
from .personalization import personalization_router

app = FastAPI()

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


def authenticated_user(authorization: str | None = Header(default=None)) -> UUID:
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
    if claims.get("aal") != "aal2":
        raise HTTPException(
            status_code=403,
            detail="Complete multi-factor authentication to continue.",
        )

    try:
        return UUID(response.json()["id"])
    except (KeyError, TypeError, ValueError) as error:
        raise HTTPException(status_code=401, detail="Supabase returned an invalid user.") from error


class ImportRequest(BaseModel):
    url: str


class TrashSelection(BaseModel):
    event_ids: list[UUID]


class EventLabelSelection(BaseModel):
    label_ids: set[UUID]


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
def list_calendars(user_id: UUID = Depends(authenticated_user)):
    with get_conn() as conn:
        rows = conn.execute(
            """
            select calendar_id, name, created_at
            from imported_calendar_sources
            where user_id = %s
            order by created_at desc
            """,
            (user_id,),
        ).fetchall()
    return [
        {
            "source_id": str(row[0]),
            "name": row[1],
            "imported_at": row[2].isoformat(),
        }
        for row in rows
    ]


@app.get("/api/events")
def list_events(user_id: UUID = Depends(authenticated_user)):
    with get_conn() as conn:
        rows = conn.execute(
            """
            select s.calendar_id, e.title, e.start_utc, e.end_utc, e.all_day,
                   e.location, s.name, s.created_at, e.event_id
            from imported_events e
            join imported_calendar_sources s on s.calendar_id = e.source_id
            where e.trashed_at is null and s.user_id = %s
            order by e.start_utc, s.created_at desc
            limit 500
            """,
            (user_id,),
        ).fetchall()
    return [
        {
            "source_id": str(r[0]),
            "title": r[1],
            "start": r[2].isoformat(),
            "end": r[3].isoformat(),
            "all_day": r[4],
            "location": r[5],
            "calendar": r[6],
            "imported_at": r[7].isoformat(),
            "event_id": str(r[8]),
        }
        for r in rows
    ]


@app.get("/api/calendar-labels")
def calendar_labels(user_id: UUID = Depends(authenticated_user)):
    with get_conn() as conn:
        conn.execute("set transaction isolation level repeatable read read only")
        labels = conn.execute(
            """select label_id, name, notes, is_hidden from calendar_labels
               where user_id = %s order by lower(name), label_id""",
            (user_id,),
        ).fetchall()
        assignments = conn.execute(
            """select assignment.event_id, array_agg(assignment.label_id order by assignment.label_id)
               from imported_event_labels assignment
               join imported_events event on event.event_id = assignment.event_id
               where assignment.user_id = %s and event.trashed_at is null
               group by assignment.event_id""",
            (user_id,),
        ).fetchall()
    return {
        "labels": [
            {"label_id": label_id, "name": name, "notes": notes, "is_hidden": hidden}
            for label_id, name, notes, hidden in labels
        ],
        "assignments": {str(event_id): label_ids for event_id, label_ids in assignments},
    }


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
        if event is None:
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
        cursor.execute(
            "delete from imported_event_labels where event_id = %s and user_id = %s",
            (event_id, user_id),
        )
        if label_ids:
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
        rows = conn.execute(
            """
            select e.event_id, e.title, s.name, e.trashed_at,
                   e.trashed_at + interval '336 hours'
            from imported_events e
            join imported_calendar_sources s on s.calendar_id = e.source_id
            where e.trashed_at > now() - interval '336 hours' and s.user_id = %s
            order by e.trashed_at desc, e.event_id
            """,
            (user_id,),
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
        return {"restored": result.rowcount}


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
        return {"deleted": result.rowcount}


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
        return {"deleted": result.rowcount}


app.include_router(personalization_router(authenticated_user))

# Must come last so it doesn't shadow the /api routes
app.mount("/", StaticFiles(directory="frontend", html=True), name="frontend")
