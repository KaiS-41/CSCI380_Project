import logging
from contextlib import asynccontextmanager
from email.message import EmailMessage
from threading import Event, Thread
from zoneinfo import ZoneInfo

from psycopg.rows import dict_row

from .db import get_conn
from .witnesses import send_smtp_message, smtp_settings


logger = logging.getLogger(__name__)


def due_query(imported):
    if imported:
        source = "imported_events e join imported_calendar_sources s on s.calendar_id = e.source_id"
        owner = "s.user_id"
        # Imported dates are stored as UTC midnight but shown at local midnight.
        start = """case when e.all_day
                   then (e.start_utc at time zone 'UTC') at time zone p.time_zone
                   else e.start_utc end"""
    else:
        source, owner, start = "calendar_events e", "e.user_id", "e.start_utc"
    return f"""
        select e.event_id, e.title, e.all_day, u.email, p.time_zone, t.starts
        from {source}
        join user_scheduling_preferences p on p.user_id = {owner}
        join auth.users u on u.id = p.user_id
        cross join lateral (select {start} as starts,
            coalesce(e.reminder_minutes, p.default_reminder_minutes) as minutes) t
        where p.email_enabled and u.email <> '' and not e.reminder_disabled
          and e.trashed_at is null and e.completion_status <> 'completed'
          and e.emailed_for_start is distinct from e.start_utc
          and not (e.event_id = any(%s::uuid[]))
          and t.starts - make_interval(mins => t.minutes) <= now()
          and (t.starts >= now() or (t.minutes = 0 and t.starts > now() - interval '5 minutes'))
        order by t.starts
        limit 1 for update of e skip locked
    """


def send_reminder(row):
    settings = smtp_settings()
    local = row["starts"].astimezone(ZoneInfo(row["time_zone"]))
    when = local.strftime("%A, %B %d, %Y" if row["all_day"] else "%A, %B %d, %Y at %I:%M %p %Z")
    message = EmailMessage()
    message["From"] = settings.sender
    message["To"] = row["email"]
    title = " ".join(row["title"].splitlines())
    message["Subject"] = f'MyTime Event Reminder - "{title}"'
    message.set_content(f'This is a reminder that you have an event called "{title}" at "{when}"')
    send_smtp_message(settings, message)


def deliver_due(stop):
    with get_conn() as conn, conn.cursor(row_factory=dict_row) as cursor:
        conn.autocommit = True
        for imported, table in ((False, "calendar_events"), (True, "imported_events")):
            query = due_query(imported)
            failed = []
            while not stop.is_set():
                # Lock just this occurrence across workers until SMTP accepts it.
                with conn.transaction():
                    row = cursor.execute(query, (failed,)).fetchone()
                    if not row:
                        break
                    try:
                        send_reminder(row)
                    except Exception as error:
                        logger.warning("Reminder delivery failed (%s)", type(error).__name__)
                        failed.append(row["event_id"])
                        continue
                    cursor.execute(
                        f"update {table} set emailed_for_start = start_utc where event_id = %s",
                        (row["event_id"],),
                    )


def run_worker(stop):
    while not stop.is_set():
        try:
            deliver_due(stop)
        except Exception:
            logger.exception("Could not check email reminders")
        stop.wait(15)


@asynccontextmanager
async def reminder_lifespan(app):
    stop = Event()
    worker = Thread(target=run_worker, args=(stop,), daemon=True)
    worker.start()
    try:
        yield
    finally:
        stop.set()
        worker.join(timeout=20)
