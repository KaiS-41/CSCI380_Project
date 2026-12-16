from datetime import date
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException
from psycopg.errors import UniqueViolation
from psycopg.rows import dict_row
from pydantic import BaseModel, Field, StringConstraints, field_validator, model_validator

from .db import get_conn
from .witnesses import smtp_settings


NonBlank = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
ClockTime = Annotated[str, StringConstraints(
    pattern=r"^(?:(?:[01][0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9](?:\.[0-9]{1,6})?)?|24:00(?::00(?:\.0{1,6})?)?)$",
)]


class Goal(BaseModel):
    title: NonBlank
    notes: str | None = None
    target_date: date | None = None
    completed: bool = False


class Label(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]
    notes: str | None = None
    color: Annotated[str, StringConstraints(
        strip_whitespace=True, to_upper=True,
        pattern=r"^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$",
    )] = "#5145BD"


class SettingsGoal(BaseModel):
    goal_id: UUID
    title: NonBlank
    hours: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    priority: Literal["low", "medium", "high"] | None = None


class SettingsLabel(Label):
    label_id: UUID


class SchedulingWindow(BaseModel):
    weekday: int = Field(ge=1, le=7)
    start_local: ClockTime
    end_local: ClockTime

    @model_validator(mode="after")
    def validate_range(self):
        def seconds(value: str) -> float:
            hours, minutes, *remainder = value.split(":")
            return int(hours) * 3600 + int(minutes) * 60 + float(remainder[0] if remainder else 0)

        if seconds(self.end_local) <= seconds(self.start_local):
            raise ValueError("End time must be after start time on the same day.")
        return self


class TimeZoneSettings(BaseModel):
    time_zone: NonBlank

    @field_validator("time_zone")
    @classmethod
    def validate_time_zone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError) as error:
            raise ValueError("Enter an IANA time zone such as America/New_York.") from error
        return value


class Scheduling(TimeZoneSettings):
    windows: list[SchedulingWindow]


ReminderMinutes = Literal[0, 10, 15, 30, 60, 120, 1440]


class Notifications(TimeZoneSettings):
    email_enabled: bool
    default_reminder_minutes: ReminderMinutes


class SettingsChanges(BaseModel):
    notifications: Notifications | None = None
    goals: list[SettingsGoal]
    labels: list[SettingsLabel]
    removed_goals: list[UUID]
    removed_labels: list[UUID]
    scheduling: Scheduling | None = None


def read_scheduling(cursor, user_id: UUID) -> dict:
    rows = cursor.execute(
        """select p.time_zone, w.weekday, w.start_local::text as start_local,
                  w.end_local::text as end_local
           from user_scheduling_preferences p
           left join user_scheduling_windows w using (user_id)
           where p.user_id = %s
           order by w.weekday, w.start_local, w.end_local""",
        (user_id,),
    ).fetchall()
    return {
        "time_zone": rows[0]["time_zone"] if rows else None,
        "windows": [
            {key: row[key] for key in ("weekday", "start_local", "end_local")}
            for row in rows if row["weekday"] is not None
        ],
    }


def write_scheduling(conn, user_id: UUID, scheduling: Scheduling):
    try:
        with conn.cursor() as cursor:
            cursor.execute(
                """insert into user_scheduling_preferences (user_id, time_zone)
                   values (%s, %s)
                   on conflict (user_id) do update set time_zone = excluded.time_zone""",
                (user_id, scheduling.time_zone),
            )
            cursor.execute("delete from user_scheduling_windows where user_id = %s", (user_id,))
            cursor.executemany(
                """insert into user_scheduling_windows (user_id, weekday, start_local, end_local)
                   values (%s, %s, %s::time, %s::time)""",
                [(user_id, row.weekday, row.start_local, row.end_local) for row in scheduling.windows],
            )
    except UniqueViolation as error:
        raise HTTPException(status_code=409, detail="Remove duplicate scheduling windows.") from error


def read_personalization(user_id: UUID) -> dict:
    """Load the private planner inputs for an authenticated user."""
    with get_conn() as conn, conn.cursor(row_factory=dict_row) as cursor:
        cursor.execute("set transaction isolation level repeatable read read only")
        goals = cursor.execute(
            """select goal_id, title, notes, target_date, completed_at, hours, priority
               from user_goals where user_id = %s order by created_at, goal_id""",
            (user_id,),
        ).fetchall()
        label_rows = cursor.execute(
            """select label_id, name, notes, color
               from calendar_labels where user_id = %s order by lower(name), label_id""",
            (user_id,),
        ).fetchall()
        scheduling = read_scheduling(cursor, user_id)
        notifications = cursor.execute(
            """select email_enabled, default_reminder_minutes
               from user_scheduling_preferences where user_id = %s""",
            (user_id,),
        ).fetchone()
    return {
        "notifications": notifications or {"email_enabled": False, "default_reminder_minutes": 30},
        "goals": goals,
        "labels": label_rows,
        "scheduling": scheduling,
    }


def personalization_router(authenticated_user) -> APIRouter:
    router = APIRouter(prefix="/api/personalization")
    CurrentUser = Annotated[UUID, Depends(authenticated_user)]

    @router.get("")
    def get_personalization(user_id: CurrentUser):
        return read_personalization(user_id)

    @router.patch("", status_code=204)
    def save_settings(changes: SettingsChanges, user_id: CurrentUser):
        try:
            with get_conn() as conn:
                conn.execute("select pg_advisory_xact_lock(hashtext(%s))", (str(user_id),))
                conn.execute(
                    "delete from user_goals where user_id = %s and goal_id = any(%s::uuid[])",
                    (user_id, changes.removed_goals),
                )
                conn.execute(
                    "delete from calendar_labels where user_id = %s and label_id = any(%s::uuid[])",
                    (user_id, changes.removed_labels),
                )
                for goal in changes.goals:
                    result = conn.execute(
                        """insert into user_goals (goal_id, user_id, title, hours, priority)
                           values (%s, %s, %s, %s, %s)
                           on conflict (goal_id) do update set
                             title = excluded.title, hours = excluded.hours, priority = excluded.priority
                           where user_goals.user_id = excluded.user_id""",
                        (goal.goal_id, user_id, goal.title, goal.hours, goal.priority),
                    )
                    if not result.rowcount:
                        raise HTTPException(status_code=404, detail="Goal unavailable.")
                for label in changes.labels:
                    result = conn.execute(
                        """insert into calendar_labels (label_id, user_id, name, notes, color)
                           values (%s, %s, %s, %s, %s)
                           on conflict (label_id) do update set
                             name = excluded.name, color = excluded.color
                           where calendar_labels.user_id = excluded.user_id""",
                        (label.label_id, user_id, label.name, label.notes, label.color),
                    )
                    if not result.rowcount:
                        raise HTTPException(status_code=404, detail="Label unavailable.")
                if changes.scheduling is not None:
                    write_scheduling(conn, user_id, changes.scheduling)
                if preferences := changes.notifications:
                    if preferences.email_enabled:
                        smtp_settings()
                    conn.execute(
                        """insert into user_scheduling_preferences
                             (user_id, time_zone, email_enabled, default_reminder_minutes)
                           values (%s, %s, %s, %s)
                           on conflict (user_id) do update set
                             email_enabled = excluded.email_enabled,
                             default_reminder_minutes = excluded.default_reminder_minutes""",
                        (user_id, preferences.time_zone, preferences.email_enabled,
                         preferences.default_reminder_minutes),
                    )
        except UniqueViolation as error:
            raise HTTPException(status_code=409, detail="Label names must be unique.") from error

    @router.put("/goals/{goal_id}")
    def save_goal(goal_id: UUID, goal: Goal, user_id: CurrentUser):
        with get_conn() as conn, conn.cursor(row_factory=dict_row) as cursor:
            saved = cursor.execute(
                """
                insert into user_goals (goal_id, user_id, title, notes, target_date, completed_at)
                values (%s, %s, %s, %s, %s, case when %s then now() end)
                on conflict (goal_id) do update
                set title = excluded.title, notes = excluded.notes, target_date = excluded.target_date,
                    completed_at = case when excluded.completed_at is not null
                                        then coalesce(user_goals.completed_at, excluded.completed_at) end
                where user_goals.user_id = excluded.user_id
                returning goal_id, title, notes, target_date, completed_at
                """,
                (goal_id, user_id, goal.title, goal.notes, goal.target_date, goal.completed),
            ).fetchone()
            if saved is None:
                raise HTTPException(status_code=404, detail="Goal unavailable.")
        return saved

    @router.put("/labels/{label_id}")
    def save_label(label_id: UUID, label: Label, user_id: CurrentUser):
        try:
            with get_conn() as conn, conn.cursor(row_factory=dict_row) as cursor:
                saved = cursor.execute(
                    """
                    insert into calendar_labels (label_id, user_id, name, notes, color)
                    values (%s, %s, %s, %s, %s)
                    on conflict (label_id) do update
                    set name = excluded.name, notes = excluded.notes, color = excluded.color
                    where calendar_labels.user_id = excluded.user_id
                    returning label_id, name, notes, color
                    """,
                    (label_id, user_id, label.name, label.notes, label.color),
                ).fetchone()
                if saved is None:
                    raise HTTPException(status_code=404, detail="Label unavailable.")
        except UniqueViolation as error:
            raise HTTPException(status_code=409, detail="You already have a label with that name.") from error
        return saved

    @router.delete("/labels/{label_id}", status_code=204)
    def remove_label(label_id: UUID, user_id: CurrentUser):
        with get_conn() as conn:
            conn.execute(
                "delete from calendar_labels where label_id = %s and user_id = %s",
                (label_id, user_id),
            )

    @router.put("/scheduling")
    def save_scheduling(scheduling: Scheduling, user_id: CurrentUser):
        with get_conn() as conn:
            write_scheduling(conn, user_id, scheduling)
        return scheduling

    return router
