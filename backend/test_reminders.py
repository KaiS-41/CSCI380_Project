"""Use a disposable local database with schema.sql and a stub auth.users table."""
import os
import unittest
from datetime import datetime, timezone
from threading import Event
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from .db import get_conn
from .main import app, authenticated_user
from .reminders import deliver_due, send_reminder


class ReminderFormatTests(unittest.TestCase):
    @patch("backend.reminders.smtp_settings")
    @patch("backend.reminders.send_smtp_message")
    def test_email_format(self, send, settings):
        settings.return_value.sender = "sender@example.org"
        for all_day, when in [(True, "Tuesday, December 15, 2026"),
                              (False, "Tuesday, December 15, 2026 at 02:00 PM EST")]:
            with self.subTest(all_day=all_day):
                send_reminder({
                    "title": "Team\r\nMeeting", "email": "owner@example.org",
                    "starts": datetime(2026, 12, 15, 19, tzinfo=timezone.utc),
                    "time_zone": "America/New_York", "all_day": all_day,
                })
                message = send.call_args.args[1]
                self.assertEqual(message["Subject"], 'MyTime Event Reminder - "Team Meeting"')
                self.assertEqual(message.get_content(),
                                 f'This is a reminder that you have an event called "Team Meeting" at "{when}"\n')


@unittest.skipUnless(os.getenv("MYTIME_TEST_DATABASE_URL"), "Requires a disposable test database")
class ReminderTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, DATABASE_URL=os.environ["MYTIME_TEST_DATABASE_URL"],
                         SMTP_HOST="smtp.example.org", SMTP_FROM_EMAIL="sender@example.org",
                         SMTP_USERNAME="", SMTP_PASSWORD="", SMTP_PORT="465", SMTP_USE_SSL="true",
                         APP_BASE_URL="https://example.org")
        env.start()
        self.addCleanup(env.stop)
        self.user = uuid4()
        app.dependency_overrides[authenticated_user] = lambda: self.user
        self.addCleanup(app.dependency_overrides.pop, authenticated_user)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        with get_conn() as conn:
            conn.execute("insert into auth.users (id,email) values (%s,'owner@example.org')", (self.user,))
            calendar = conn.execute(
                "insert into calendars (user_id,name) values (%s,'Test') returning calendar_id",
                (self.user,),
            ).fetchone()[0]
            for title, minutes, offset in [
                ("Default", None, 25), ("Later", 10, 25), ("Earlier", 60, 45),
                ("Starting", 0, -1), ("Off", None, 20), ("Done", None, 20),
            ]:
                conn.execute(
                    """insert into calendar_events
                       (user_id,calendar_id,title,reminder_minutes,start_utc,end_utc,completion_status)
                       values (%s,%s,%s,%s,now()+make_interval(mins => %s),now()+interval '1 hour',%s)""",
                    (self.user, calendar, title, minutes, offset, "completed" if title == "Done" else "pending"),
                )
            conn.execute(
                """with source as (insert into imported_calendar_sources (user_id,name,ics_url)
                   values (%s,'Feed','https://example.org') returning calendar_id)
                   insert into imported_events (source_id,uid,title,start_utc,end_utc)
                   select calendar_id,'1','Imported',now()+interval '20 minutes',now()+interval '1 hour'
                   from source""", (self.user,),
            )
        self.addCleanup(self.remove_user)

    def remove_user(self):
        with get_conn() as conn:
            conn.execute("delete from auth.users where id = %s", (self.user,))

    @patch("backend.reminders.send_smtp_message")
    def test_delivery(self, send):
        path = "/api/personalization"
        preferences = self.client.get(path).json()["notifications"]
        self.assertFalse(preferences["email_enabled"])
        deliver_due(Event())
        send.assert_not_called()
        preferences.update(email_enabled=True, default_reminder_minutes=30)
        response = self.client.patch(path, json={
            "notifications": dict(preferences, time_zone="America/New_York"),
            "goals": [], "labels": [], "removed_goals": [], "removed_labels": [],
        })
        self.assertEqual(response.status_code, 204)
        self.assertEqual(self.client.get(path).json()["notifications"], preferences)
        events = self.client.get("/api/events?include_personal=true").json()
        off = next(row["event_id"] for row in events if row["title"] == "Off")
        self.assertEqual(self.client.patch(f"/api/events/{off}", json={
            "reminder_minutes": None, "reminder_disabled": True,
        }).status_code, 204)
        send.side_effect = [OSError(), None, None, None]
        deliver_due(Event())
        self.assertEqual(send.call_count, 4)
        send.side_effect = None
        deliver_due(Event())
        deliver_due(Event())
        messages = [call.args[1] for call in send.call_args_list[1:]]
        self.assertCountEqual([m["Subject"] for m in messages],
                              [f'MyTime Event Reminder - "{title}"'
                               for title in ("Default", "Earlier", "Starting", "Imported")])
        self.assertTrue(all(m["To"] == "owner@example.org" for m in messages))
