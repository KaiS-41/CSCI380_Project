from uuid import UUID

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .db import get_conn
from .importer import fetch_ics, normalize_url, parse_events

app = FastAPI()


class ImportRequest(BaseModel):
    url: str


class TrashSelection(BaseModel):
    event_ids: list[UUID]


@app.get("/api/health")
def health():
    with get_conn() as conn:
        row = conn.execute("select now()").fetchone()
    return {"ok": True, "db_time": row[0].isoformat()}


@app.post("/api/import")
def import_calendar(req: ImportRequest):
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
                "SELECT name FROM imported_calendar_sources"
            ).fetchall()
        }
        unique_name = name
        dupe = 1
        while unique_name in existing_names:
            unique_name = f"{name} {dupe}"
            dupe += 1

        source_id = conn.execute(
            """
            insert into imported_calendar_sources (name, ics_url) values (%s, %s)
            returning calendar_id
            """,
            (unique_name, url),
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
def list_calendars():
    with get_conn() as conn:
        rows = conn.execute(
            """
            select calendar_id, name, created_at
            from imported_calendar_sources
            order by created_at desc
            """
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
def list_events():
    with get_conn() as conn:
        rows = conn.execute(
            """
            select s.calendar_id, e.title, e.start_utc, e.end_utc, e.all_day,
                   e.location, s.name, s.created_at, e.event_id
            from imported_events e
            join imported_calendar_sources s on s.calendar_id = e.source_id
            where e.trashed_at is null
            order by e.start_utc, s.created_at desc
            limit 500
            """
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


@app.post("/api/events/{event_id}/trash")
def trash_event(event_id: UUID):
    with get_conn() as conn:
        result = conn.execute(
            """
            update imported_events
            set trashed_at = now()
            where event_id = %s and trashed_at is null
            """,
            (event_id,),
        )
        if not result.rowcount:
            raise HTTPException(status_code=404, detail="This event is no longer on the calendar.")
    return {"trashed": True}


@app.get("/api/trash")
def list_trash():
    with get_conn() as conn:
        conn.execute(
            """
            delete from imported_events
            where trashed_at <= now() - interval '336 hours'
            """
        )
        rows = conn.execute(
            """
            select e.event_id, e.title, s.name, e.trashed_at,
                   e.trashed_at + interval '336 hours'
            from imported_events e
            join imported_calendar_sources s on s.calendar_id = e.source_id
            where e.trashed_at > now() - interval '336 hours'
            order by e.trashed_at desc, e.event_id
            """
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
def restore_events(selection: TrashSelection):
    with get_conn() as conn:
        result = conn.execute(
            """
            update imported_events
            set trashed_at = null
            where event_id = any(%s::uuid[])
              and trashed_at > now() - interval '336 hours'
            """,
            (selection.event_ids,),
        )
        return {"restored": result.rowcount}


@app.post("/api/trash/delete")
def delete_trashed_events(selection: TrashSelection):
    with get_conn() as conn:
        result = conn.execute(
            """
            delete from imported_events
            where event_id = any(%s::uuid[]) and trashed_at is not null
            """,
            (selection.event_ids,),
        )
        return {"deleted": result.rowcount}


@app.delete("/api/trash")
def empty_trash():
    with get_conn() as conn:
        result = conn.execute("delete from imported_events where trashed_at is not null")
        return {"deleted": result.rowcount}


# Must come last so it doesn't shadow the /api routes
app.mount("/", StaticFiles(directory="frontend", html=True), name="frontend")
