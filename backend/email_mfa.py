import hmac
import os
import secrets
import smtplib
from email.message import EmailMessage
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, Field

from .db import get_conn
from .witnesses import send_smtp_message, smtp_settings


class EmailCode(BaseModel):
    code: str = Field(pattern=r"^[0-9]{6}$")


def email_mfa_key(user):
    if not user.get("email_confirmed_at") or not user.get("email") or user.get("is_anonymous"):
        return None
    key = os.environ.get("EMAIL_MFA_SECRET", "").encode()
    return key if len(key) >= 32 else None


def email_mfa_configured(user):
    if not email_mfa_key(user):
        return False
    try:
        smtp_settings()
    except HTTPException:
        return False
    return True


def eligible_email_session(claims, user):
    key = email_mfa_key(user)
    if not key or claims.get("aal") != "aal1":
        return None
    methods = claims.get("amr", [])
    if not any(isinstance(entry, dict) and entry.get("method") == "password" for entry in methods):
        return None
    try:
        return UUID(user["id"]), UUID(claims["session_id"]), user["email"], key
    except (KeyError, TypeError, ValueError):
        return None


def email_verified(claims, user):
    session = eligible_email_session(claims, user)
    if session is None:
        return False
    user_id, session_id, email, _ = session
    with get_conn() as conn:
        return conn.execute(
            """
            select exists (
                select 1 from mytime_private.email_mfa_challenges c
                join auth.sessions s on s.id = c.session_id and s.user_id = c.user_id
                where c.user_id = %s and c.session_id = %s and c.email = %s
                  and c.verified_at > now() - interval '12 hours'
            )
            """,
            (user_id, session_id, email),
        ).fetchone()[0]


def require_email_session(claims, user):
    session = eligible_email_session(claims, user)
    if session is None:
        raise HTTPException(403, "Email verification requires a password session and a confirmed email address.")
    return session


def code_digest(key, session_id, code):
    return hmac.digest(key, f"{session_id}:{code}".encode(), "sha256")


def send_email_code(claims, user):
    user_id, session_id, email, key = require_email_session(claims, user)
    settings = smtp_settings()
    code = f"{secrets.randbelow(1_000_000):06d}"
    with get_conn() as conn:
        conn.execute("select pg_advisory_xact_lock(hashtext(%s))", (f"email-mfa:{user_id}",))
        recent, cooldown = conn.execute(
            """
            select count(*), coalesce(bool_or(created_at > now() - interval '60 seconds'), false)
              from mytime_private.email_mfa_challenges
             where user_id = %s and created_at > now() - interval '1 hour'
            """,
            (user_id,),
        ).fetchone()
        if cooldown or recent >= 5:
            raise HTTPException(429, "Please wait before requesting another email code.")
        conn.execute(
            """
            delete from mytime_private.email_mfa_challenges
            where created_at <= now() - interval '1 day'
            """
        )
        conn.execute(
            """
            update mytime_private.email_mfa_challenges set digest = null
            where session_id = %s and digest is not null
            """,
            (session_id,),
        )
        conn.execute(
            """
            insert into mytime_private.email_mfa_challenges (user_id, session_id, email, digest)
            values (%s, %s, %s, %s)
            """,
            (user_id, session_id, email, code_digest(key, session_id, code)),
        )

    message = EmailMessage()
    message["From"] = settings.sender
    message["To"] = email
    message["Subject"] = "Your MyTime verification code"
    message.set_content(f"Your MyTime verification code is {code}. It expires in 5 minutes.")
    try:
        send_smtp_message(settings, message)
    except (OSError, smtplib.SMTPException) as error:
        raise HTTPException(503, "Could not send the verification email. Please try again shortly.") from error


def verify_email_code(claims, user, code):
    user_id, session_id, email, key = require_email_session(claims, user)
    verified = False
    with get_conn() as conn:
        conn.execute("select pg_advisory_xact_lock(hashtext(%s))", (f"email-mfa:{user_id}",))
        row = conn.execute(
            """
            select c.id, c.digest
            from mytime_private.email_mfa_challenges c
            join auth.sessions s on s.id = c.session_id and s.user_id = c.user_id
            where c.user_id = %s and c.session_id = %s and c.email = %s
              and c.created_at > now() - interval '5 minutes'
              and c.digest is not null and c.failed_attempts < 5
            order by c.id desc limit 1
            """,
            (user_id, session_id, email),
        ).fetchone()
        if row:
            challenge_id, digest = row
            verified = hmac.compare_digest(digest, code_digest(key, session_id, code))
            if verified:
                conn.execute(
                    """
                    update mytime_private.email_mfa_challenges
                    set digest = null, verified_at = now() where id = %s
                    """,
                    (challenge_id,),
                )
            else:
                conn.execute(
                    "update mytime_private.email_mfa_challenges set failed_attempts = failed_attempts + 1 where id = %s",
                    (challenge_id,),
                )
    if not verified:
        raise HTTPException(400, "That code is invalid or expired. Check the code or request a new one.")
