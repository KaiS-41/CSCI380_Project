import html
import os
import re
import smtplib
import ssl
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from email.message import EmailMessage
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, StringConstraints, field_validator

from .db import get_conn


EmailAddress = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=320)]
EMAIL_PATTERN = re.compile(r"^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$")


class WitnessInvite(BaseModel):
    email: EmailAddress

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        normalized = value.lower()
        if not EMAIL_PATTERN.fullmatch(normalized):
            raise ValueError("Enter a valid email address.")
        return normalized


class InvitationResponse(BaseModel):
    status: Literal["accepted", "declined"]


@dataclass(frozen=True)
class SMTPSettings:
    host: str
    port: int
    sender: str
    username: str
    password: str
    use_ssl: bool
    app_base_url: str


def smtp_settings() -> SMTPSettings:
    host = os.environ.get("SMTP_HOST", "").strip()
    sender = os.environ.get("SMTP_FROM_EMAIL", "").strip()
    username = os.environ.get("SMTP_USERNAME", "").strip()
    password = os.environ.get("SMTP_PASSWORD", "")
    app_base_url = os.environ.get("APP_BASE_URL", "").strip().rstrip("/")
    ssl_value = os.environ.get("SMTP_USE_SSL", "true").strip().lower()
    try:
        port = int(os.environ.get("SMTP_PORT", "465"))
    except ValueError as error:
        raise HTTPException(
            status_code=503,
            detail="The email sender is not configured correctly.",
        ) from error

    parsed_base_url = urlsplit(app_base_url)
    if (
        not host
        or not EMAIL_PATTERN.fullmatch(sender.lower())
        or not app_base_url
        or parsed_base_url.scheme not in ("http", "https")
        or not parsed_base_url.netloc
        or parsed_base_url.query
        or parsed_base_url.fragment
        or not 1 <= port <= 65535
        or bool(username) != bool(password)
        or ssl_value not in ("true", "false", "1", "0", "yes", "no")
    ):
        raise HTTPException(
            status_code=503,
            detail="The email sender is not configured correctly.",
        )

    return SMTPSettings(
        host=host,
        port=port,
        sender=sender,
        username=username,
        password=password,
        use_ssl=ssl_value in ("true", "1", "yes"),
        app_base_url=app_base_url,
    )

# How to send the email to witness
def send_invitation_email(
    settings: SMTPSettings, recipient: str, inviter_name: str ) -> None:
    invitation_url = f"{settings.app_base_url}/witnesses.html"
    message = EmailMessage()
    message["From"] = settings.sender
    message["To"] = recipient
    message["Subject"] = "MyTime witness invitation"
    message.set_content(
        f"{inviter_name} is inviting you to be a witness.\n"
        f"Click here to view invitation: {invitation_url}\n"
    )
    message.add_alternative(
        f"<p>{html.escape(inviter_name)} is inviting you to be a witness.</p>"
        f'<p><a href="{html.escape(invitation_url, quote=True)}">'
        "Click here to view invitation</a></p>",
        subtype="html",
    )

    send_smtp_message(settings, message)


def send_smtp_message(settings: SMTPSettings, message: EmailMessage) -> None:
    context = ssl.create_default_context()
    if settings.use_ssl:
        with smtplib.SMTP_SSL(
            settings.host, settings.port, timeout=15, context=context
        ) as server:
            _send_message(server, settings, message)
    else:
        with smtplib.SMTP(settings.host, settings.port, timeout=15) as server:
            server.ehlo()
            server.starttls(context=context)
            server.ehlo()
            _send_message(server, settings, message)

# Sending email to the owner if accepted or declined the invitation
def send_invitation_response_email(
    settings: SMTPSettings,
    recipient: str,
    witness_name: str,
    status: Literal["accepted", "declined"],
) -> None:
    witnesses_url = f"{settings.app_base_url}/witnesses.html"
    response_text = "accepted" if status == "accepted" else "declined"
    message = EmailMessage()
    message["From"] = settings.sender
    message["To"] = recipient
    message["Subject"] = f"Your MyTime witness invitation was {response_text}"
    message.set_content(
        f"{witness_name} {response_text} your invitation to be a witness.\n"
        f"View your witnesses: {witnesses_url}\n"
    )

    context = ssl.create_default_context()
    if settings.use_ssl:
        with smtplib.SMTP_SSL(
            settings.host, settings.port, timeout=15, context=context
        ) as server:
            _send_message(server, settings, message)
    else:
        with smtplib.SMTP(settings.host, settings.port, timeout=15) as server:
            server.ehlo()
            server.starttls(context=context)
            server.ehlo()
            _send_message(server, settings, message)


def send_nudge_email(
    settings: SMTPSettings,
    recipient: str,
    witness_name: str,
    task_title: str,
    event_date: date,
) -> None:
    message = EmailMessage()
    message["From"] = settings.sender
    message["To"] = recipient
    message["Subject"] = "MyTime task reminder"
    message.set_content(
        f"{witness_name} is reminding you about {task_title} which starts on {event_date}."
    )
    context = ssl.create_default_context()
    if settings.use_ssl:
        with smtplib.SMTP_SSL(
            settings.host, settings.port, timeout=15, context=context
        ) as server:
            _send_message(server, settings, message)
    else:
        with smtplib.SMTP(settings.host, settings.port, timeout=15) as server:
            server.ehlo()
            server.starttls(context=context)
            server.ehlo()
            _send_message(server, settings, message)


def _send_message(server, settings: SMTPSettings, message: EmailMessage) -> None:
    if settings.username:
        server.login(settings.username, settings.password)
    refused = server.send_message(message)
    if refused:
        raise smtplib.SMTPRecipientsRefused(refused)


def witnesses_router(authenticated_user) -> APIRouter:
    router = APIRouter()

    @router.get("/api/witnesses/{owner_id}/tasks")
    def list_witness_tasks(
        owner_id: UUID,
        user_id: UUID = Depends(authenticated_user),
        event_day: date = Query(...),
        time_zone: str = Query(..., min_length=1, max_length=100),
    ):
        try:
            zone = ZoneInfo(time_zone)
        except (ZoneInfoNotFoundError, ValueError) as error:
            raise HTTPException(status_code=422, detail="Invalid time zone.") from error

        day_start = datetime.combine(event_day, time.min).replace(tzinfo=zone)
        next_day_start = datetime.combine(
            event_day + timedelta(days=1), time.min
        ).replace(tzinfo=zone)
        start_utc = day_start.astimezone(timezone.utc)
        end_utc = next_day_start.astimezone(timezone.utc)

        with get_conn() as conn:
            conn.execute("set transaction isolation level repeatable read read only")
            accepted = conn.execute(
                """
                select 1
                from witness_access
                where owner_id = %s and witness_id = %s and status = 'accepted'
                """,
                (owner_id, user_id),
            ).fetchone()
            if accepted is None:
                raise HTTPException(
                    status_code=404,
                    detail="Accepted witness relationship not found.",
                )

            rows = conn.execute(
                """
                with accepted_access as (
                    select owner_id
                    from witness_access
                    where owner_id = %s and witness_id = %s and status = 'accepted'
                ),
                owner_events as (
                    select event.event_id, event.priority_score, event.completion_status,
                           event.start_utc, event.all_day, false as imported
                    from accepted_access access
                    join calendars calendar on calendar.user_id = access.owner_id
                    join calendar_events event
                      on event.user_id = calendar.user_id
                     and event.calendar_id = calendar.calendar_id
                    where event.trashed_at is null

                    union all
                    
                    select event.event_id, event.priority_score, event.completion_status,
                           event.start_utc, event.all_day, true as imported
                    from accepted_access access
                    join imported_calendar_sources source on source.user_id = access.owner_id
                    join imported_events event on event.source_id = source.calendar_id
                    where event.trashed_at is null
                )
                select event_id, priority_score, completion_status, start_utc
                from owner_events
                where (
                    (imported and all_day
                     and (start_utc at time zone 'UTC')::date = %s)
                    or (
                        not (imported and all_day)
                        and start_utc >= %s
                        and start_utc < %s
                    )
                )
                order by priority_score desc nulls last, event_id
                """,
                (owner_id, user_id, event_day, start_utc, end_utc),
            ).fetchall()
        return [
            {
                "event_id": str(event_id),
                "priority_score": priority_score,
                "completion_status": completion_status,
                "start_utc": start_utc.isoformat(),
            }
            for event_id, priority_score, completion_status, start_utc in rows
        ]

    @router.post("/api/witnesses/{owner_id}/tasks/{event_id}/nudge")
    def nudge_owner(
        owner_id: UUID,
        event_id: UUID,
        user_id: UUID = Depends(authenticated_user),
    ):
        with get_conn() as conn:
            task = conn.execute(
                """
                select owner_account.email,
                       coalesce(nullif(witness.raw_user_meta_data->>'username', ''), witness.email),
                       task.title,
                       task.event_date
                from witness_access access
                join auth.users owner_account on owner_account.id = access.owner_id
                join auth.users witness on witness.id = access.witness_id
                join lateral (
                    select event.title,
                           (event.start_utc at time zone 'UTC')::date as event_date
                    from calendar_events event
                    where event.event_id = %s
                      and event.user_id = access.owner_id
                      and event.trashed_at is null

                    union all

                    select event.title,
                           (event.start_utc at time zone 'UTC')::date as event_date
                    from imported_events event
                    join imported_calendar_sources source
                      on source.calendar_id = event.source_id
                    where event.event_id = %s
                      and source.user_id = access.owner_id
                      and event.trashed_at is null
                ) task on true
                where access.owner_id = %s
                  and access.witness_id = %s
                  and access.status = 'accepted'
                """,
                (event_id, event_id, owner_id, user_id),
            ).fetchone()
            if task is None:
                raise HTTPException(
                    status_code=404,
                    detail="Accepted witness relationship or event not found.",
                )
            recipient_email, witness_name, task_title, event_date = task
            if not recipient_email:
                raise HTTPException(
                    status_code=409,
                    detail="The event owner does not have an email address.",
                )
            settings = smtp_settings()

        try:
            send_nudge_email(
                settings, recipient_email, witness_name, task_title, event_date
            )
        except (OSError, smtplib.SMTPException) as error:
            raise HTTPException(
                status_code=502,
                detail="The reminder email could not be sent.",
            ) from error
        return {"sent": True}

    @router.get("/api/witnesses")
    def list_witnesses(user_id: UUID = Depends(authenticated_user)):
        with get_conn() as conn:
            rows = conn.execute(
                # Verifys that username is not null, if so, defualt to email address
                """
                select access.witness_id, account.email,
                       coalesce(nullif(account.raw_user_meta_data->>'username', ''), account.email),
                       access.status, access.invited_at
                from witness_access access
                join auth.users account on account.id = access.witness_id
                where access.owner_id = %s
                order by access.invited_at desc, access.witness_id
                """,
                (user_id,),
            ).fetchall()
        return [
            {
                "witness_id": str(witness_id),
                "email": email,
                "name": name,
                "status": status,
                "invited_at": invited_at.isoformat(),
            }
            for witness_id, email, name, status, invited_at in rows
        ]

    @router.get("/api/witness-invitations")
    def list_invitations(user_id: UUID = Depends(authenticated_user)):
        with get_conn() as conn:
            rows = conn.execute(
                """
                select access.owner_id, account.email,
                       coalesce(nullif(account.raw_user_meta_data->>'username', ''), account.email),
                       access.status, access.invited_at
                from witness_access access
                join auth.users account on account.id = access.owner_id
                where access.witness_id = %s
                  and access.status in ('pending', 'accepted')
                order by case when access.status = 'pending' then 0 else 1 end,
                         access.invited_at desc, access.owner_id
                """,
                (user_id,),
            ).fetchall()
        return [
            {
                "owner_id": str(owner_id),
                "email": email,
                "name": name,
                "status": status,
                "invited_at": invited_at.isoformat(),
            }
            for owner_id, email, name, status, invited_at in rows
        ]

    @router.post("/api/witnesses")
    def invite_witness(invite: WitnessInvite, user_id: UUID = Depends(authenticated_user)):
        with get_conn() as conn:
            account = conn.execute(
                "select id, email from auth.users where lower(email) = %s",
                (invite.email,),
            ).fetchone()
            if account is None:
                raise HTTPException(status_code=404, detail="No account matches that email.")

            witness_id, recipient_email = account
            if witness_id == user_id:
                raise HTTPException(status_code=400, detail="You can't invite yourself.")

            inviter = conn.execute(
                """
                select coalesce(nullif(raw_user_meta_data->>'username', ''), email)
                from auth.users where id = %s
                """,
                (user_id,),
            ).fetchone()
            if inviter is None:
                raise HTTPException(status_code=401, detail="Your account could not be verified.")

            inserted = conn.execute(
                """
                insert into witness_access (owner_id, witness_id, status)
                values (%s, %s, 'pending')
                on conflict (owner_id, witness_id) do nothing
                returning witness_id
                """,
                (user_id, witness_id),
            ).fetchone()
            if inserted is None:
                return {"invited": False}

            settings = smtp_settings()

        try:
            send_invitation_email(settings, recipient_email, inviter[0])
        except (OSError, smtplib.SMTPException) as error:
            raise HTTPException(
                status_code=502,
                detail=(
                    "The invitation was saved, but its email notification could not be sent. "
                    "The recipient can still view it on the Witnesses page."
                ),
            ) from error

        return {"invited": True}

    @router.delete("/api/witnesses/{witness_id}")
    def remove_witness(witness_id: UUID, user_id: UUID = Depends(authenticated_user)):
        with get_conn() as conn:
            removed = conn.execute(
                """
                delete from witness_access
                where owner_id = %s and witness_id = %s
                returning witness_id
                """,
                (user_id, witness_id),
            ).fetchone()
            if removed is None:
                raise HTTPException(status_code=404, detail="Witness relationship not found.")
        return {"removed": True}

    @router.post("/api/witness-invitations/{owner_id}/respond")
    def respond_to_invitation(
        owner_id: UUID,
        response: InvitationResponse,
        user_id: UUID = Depends(authenticated_user),
    ):
        with get_conn() as conn:
            updated = conn.execute(
                """
                update witness_access
                set status = %s
                where owner_id = %s and witness_id = %s and status = 'pending'
                returning owner_id
                """,
                (response.status, owner_id, user_id),
            ).fetchone()
            if updated is None:
                raise HTTPException(status_code=404, detail="Invitation not found or already handled.")
            owner = conn.execute(
                """
                select account.email,
                       coalesce(nullif(witness.raw_user_meta_data->>'username', ''), witness.email)
                from auth.users account
                join auth.users witness on witness.id = %s
                where account.id = %s
                """,
                (user_id, owner_id),
            ).fetchone()
            if owner is None:
                raise HTTPException(
                    status_code=404,
                    detail="The schedule owner's account could not be found.",
                )

        recipient_email, witness_name = owner
        try:
            settings = smtp_settings()
            send_invitation_response_email(
                settings, recipient_email, witness_name, response.status
            )
        except HTTPException as error:
            raise HTTPException(
                status_code=502,
                detail=(
                    f"The invitation was {response.status}, but the notification "
                    "email could not be sent."
                ),
            ) from error
        except (OSError, smtplib.SMTPException) as error:
            raise HTTPException(
                status_code=502,
                detail=(
                    f"The invitation was {response.status}, but the notification "
                    "email could not be sent."
                ),
            ) from error
        return {"status": response.status}

    return router
