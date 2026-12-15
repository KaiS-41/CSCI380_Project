import html
import os
import re
import smtplib
import ssl
from dataclasses import dataclass
from email.message import EmailMessage
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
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
    message.add_alternative(
        f"<p>{html.escape(witness_name)} {response_text} your invitation to be a witness.</p>"
        f'<p><a href="{html.escape(witnesses_url, quote=True)}">'
        "View your witnesses</a></p>",
        subtype="html",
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
