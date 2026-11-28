import logging
import os
from secrets import compare_digest
from typing import Annotated, Literal
from uuid import UUID

import psycopg
from fastapi import FastAPI, Header, HTTPException
from psycopg.rows import dict_row
from pydantic import AwareDatetime, BaseModel, Field

from .db import connect

app = FastAPI()
logger = logging.getLogger("uvicorn.error")


class EventCreate(BaseModel):
    user_id: UUID
    title: str = Field(min_length=1)
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    kind: Literal["actual", "theoretical"] = "actual"


@app.get("/api/health/db")
def database_health():
    try:
        with connect() as conn:
            conn.execute("SELECT 1")
    except KeyError as exc:
        logger.exception("DATABASE_URL is missing")
        raise HTTPException(500, "Database configuration is missing") from exc
    except psycopg.Error as exc:
        logger.exception("Database health check failed")
        raise HTTPException(503, "Database unavailable") from exc

    return {"database": "ok"}


@app.get("/api/users/{user_id}")
def get_user(user_id: UUID, authorization: Annotated[str, Header()] = ""):
    token = os.getenv("MYTIME_INTERNAL_API_TOKEN")
    if not token or not compare_digest(authorization.encode(), f"Bearer {token}".encode()):
        raise HTTPException(401, "Internal API token required", headers={"WWW-Authenticate": "Bearer"})

    with connect() as conn, conn.cursor(row_factory=dict_row) as cursor:
        user = cursor.execute(
            "SELECT user_id, email, display_name FROM mytime.users WHERE user_id = %s", (user_id,)
        ).fetchone()
    if user is None:
        raise HTTPException(404, "User does not exist")
    return user


def retrieve_schedule(
    schedule_id: UUID, user_id: UUID, *, kind: Literal["actual", "theoretical"] = "actual"
):
    with connect() as conn, conn.cursor(row_factory=dict_row) as cursor:
        if cursor.execute("SELECT 1 FROM mytime.users WHERE user_id = %s", (user_id,)).fetchone() is None:
            raise HTTPException(404, "User does not exist")

        schedule = cursor.execute(
            "SELECT schedule_id, owner_user_id, session_id FROM mytime.schedules WHERE schedule_id = %s",
            (schedule_id,),
        ).fetchone()
        if schedule is None:
            raise HTTPException(404, "Schedule does not exist")
        if schedule["owner_user_id"] != user_id:
            raise HTTPException(403, "Schedule access denied")

        calendar = cursor.execute(
            """
            SELECT calendar_id, kind FROM mytime.schedule_calendars
            WHERE schedule_id = %s AND kind = %s
            """,
            (schedule_id, kind),
        ).fetchone()
        if calendar is None:
            raise HTTPException(404, "Schedule calendar does not exist")
        events = cursor.execute(
            """
            SELECT * FROM mytime.schedule_events
            WHERE calendar_id = %s ORDER BY starts_at, event_id
            """,
            (calendar["calendar_id"],),
        ).fetchall()
    return dict(schedule, calendar=calendar, events=events)


def retrieve_theoretical_schedule(schedule_id: UUID, user_id: UUID):
    return retrieve_schedule(schedule_id, user_id, kind="theoretical")


def has_witness_access(schedule_id: UUID, user: UUID) -> bool:
    with connect() as conn, conn.cursor() as cursor:
        return cursor.execute(
            """
            SELECT 1 FROM mytime.schedules s
            JOIN mytime.witness_access w USING (session_id)
            WHERE s.schedule_id = %s AND w.witness_user_id = %s
            """,
            (schedule_id, user),
        ).fetchone() is not None


@app.post("/api/schedules/{schedule_id}/events", status_code=201)
def schedule_event(
    schedule_id: UUID, event: EventCreate, authorization: Annotated[str, Header()] = ""
):
    token = os.getenv("MYTIME_INTERNAL_API_TOKEN")
    if not token or not compare_digest(authorization.encode(), f"Bearer {token}".encode()):
        raise HTTPException(401, "Internal API token required", headers={"WWW-Authenticate": "Bearer"})
    if event.ends_at <= event.starts_at:
        raise HTTPException(422, "Event end must be after its start")

    with connect() as conn, conn.cursor(row_factory=dict_row) as cursor:
        created = cursor.execute(
            """
            INSERT INTO mytime.schedule_events (calendar_id, title, starts_at, ends_at)
            SELECT c.calendar_id, %s, %s, %s
            FROM mytime.schedule_calendars c
            JOIN mytime.schedules s USING (schedule_id)
            WHERE s.schedule_id = %s AND s.owner_user_id = %s AND c.kind = %s
            RETURNING *
            """,
            (event.title, event.starts_at, event.ends_at, schedule_id, event.user_id, event.kind),
        ).fetchone()
        if created is None:
            raise HTTPException(404, "Schedule calendar does not exist for this user")
    return created
