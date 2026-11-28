import httpx
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .db import get_conn
from .importer import fetch_ics, normalize_url, parse_events

app = FastAPI()


class ImportRequest(BaseModel):
    url: str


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
        source_id = conn.execute(
            """
            insert into imported_calendar_sources (name, ics_url) values (%s, %s)
            returning calendar_id
            """,
            (name, url),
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

    return {"calendar": name, "imported": len(events)}


@app.get("/api/events")
def list_events():
    with get_conn() as conn:
        rows = conn.execute(
            """
            select e.title, e.start_utc, e.end_utc, e.all_day, e.location, s.name, s.created_at
            from imported_events e
            join imported_calendar_sources s on s.calendar_id = e.source_id
            order by e.start_utc, s.created_at desc
            limit 500
            """
        ).fetchall()
    return [
        {
            "title": r[0],
            "start": r[1].isoformat(),
            "end": r[2].isoformat(),
            "all_day": r[3],
            "location": r[4],
            "calendar": r[5],
            "imported_at": r[6].isoformat(),
        }
        for r in rows
    ]


app.mount("/", StaticFiles(directory="frontend", html=True), name="frontend")
