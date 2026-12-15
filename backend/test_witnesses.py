import smtplib
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException

from backend.witnesses import SMTPSettings, WitnessInvite, send_invitation_email, witnesses_router


class FakeResult:
    def __init__(self, value):
        self.value = value

    def fetchone(self):
        return self.value

    def fetchall(self):
        return self.value


class FakeConnection:
    def __init__(self, account=None, inserted=True, removed=True):
        self.account = account
        self.inserted = inserted
        self.removed = removed

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def execute(self, query, params):
        if "select id, email from auth.users" in query:
            return FakeResult(self.account)
        if "select coalesce(nullif(raw_user_meta_data" in query:
            return FakeResult(("Alex",))
        if "insert into witness_access" in query:
            return FakeResult((self.account[0],) if self.inserted else None)
        if "delete from witness_access" in query:
            return FakeResult((self.removed,) if self.removed else None)
        raise AssertionError(f"Unexpected SQL: {query}")


class FakeWitnessTasksConnection:
    def __init__(self, time_zone="UTC", tasks=()):
        self.time_zone = time_zone
        self.tasks = tasks
        self.queries = []

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def execute(self, query, params):
        self.queries.append((query, params))
        if "from witness_access access" in query and "user_scheduling_preferences" in query:
            return FakeResult((self.time_zone,) if self.time_zone else None)
        if "join calendar_events event" in query:
            return FakeResult(self.tasks)
        raise AssertionError(f"Unexpected SQL: {query}")


class WitnessEmailTests(unittest.TestCase):
    def setUp(self):
        self.owner_id = uuid4()
        self.witness_id = uuid4()
        router = witnesses_router(lambda: self.owner_id)
        self.invite = next(
            route.endpoint for route in router.routes
            if route.path == "/api/witnesses" and "POST" in route.methods
        )
        self.remove = next(
            route.endpoint for route in router.routes
            if route.path == "/api/witnesses/{witness_id}" and "DELETE" in route.methods
        )
        self.list_today_tasks = next(
            route.endpoint for route in router.routes
            if route.path == "/api/witnesses/{owner_id}/tasks/today" and "GET" in route.methods
        )

    def test_new_invitation_sends_email_to_existing_account(self):
        connection = FakeConnection((self.witness_id, "witness@example.com"))
        with (
            patch("backend.witnesses.get_conn", return_value=connection),
            patch("backend.witnesses.smtp_settings") as settings,
            patch("backend.witnesses.send_invitation_email") as send,
        ):
            result = self.invite(
                WitnessInvite(email="WITNESS@example.com"), self.owner_id
            )

        self.assertEqual(result, {"invited": True})
        send.assert_called_once_with(settings.return_value, "witness@example.com", "Alex")

    def test_duplicate_invitation_does_not_send_email(self):
        connection = FakeConnection(
            (self.witness_id, "witness@example.com"), inserted=False
        )
        with (
            patch("backend.witnesses.get_conn", return_value=connection),
            patch("backend.witnesses.send_invitation_email") as send,
        ):
            result = self.invite(
                WitnessInvite(email="witness@example.com"), self.owner_id
            )

        self.assertEqual(result, {"invited": False})
        send.assert_not_called()

    def test_email_failure_reports_that_invitation_was_saved(self):
        connection = FakeConnection((self.witness_id, "witness@example.com"))
        with (
            patch("backend.witnesses.get_conn", return_value=connection),
            patch("backend.witnesses.smtp_settings"),
            patch(
                "backend.witnesses.send_invitation_email",
                side_effect=smtplib.SMTPException("SMTP unavailable"),
            ),
        ):
            with self.assertRaises(HTTPException) as raised:
                self.invite(WitnessInvite(email="witness@example.com"), self.owner_id)

        self.assertEqual(raised.exception.status_code, 502)
        self.assertIn("invitation was saved", raised.exception.detail)

    def test_owner_can_remove_witness_relationship(self):
        connection = FakeConnection(removed=True)
        with patch("backend.witnesses.get_conn", return_value=connection):
            result = self.remove(self.witness_id, self.owner_id)

        self.assertEqual(result, {"removed": True})

    def test_cannot_remove_another_owners_witness_relationship(self):
        connection = FakeConnection(removed=False)
        with patch("backend.witnesses.get_conn", return_value=connection):
            with self.assertRaises(HTTPException) as raised:
                self.remove(self.witness_id, self.owner_id)
        self.assertEqual(raised.exception.status_code, 404)

    def test_witness_sees_anonymous_open_tasks_for_today(self):
        connection = FakeWitnessTasksConnection(
            tasks=[(90, "pending"), (70, "in_progress")]
        )
        with patch("backend.witnesses.get_conn", return_value=connection):
            result = self.list_today_tasks(self.owner_id, self.witness_id)

        self.assertEqual(
            result["tasks"],
            [
                {"priority_score": 90, "status": "pending"},
                {"priority_score": 70, "status": "in_progress"},
            ],
        )
        self.assertNotIn("owner", result)
        self.assertNotIn("title", result["tasks"][0])
        self.assertIn("event.completion_status in ('pending', 'in_progress')", connection.queries[1][0])
        self.assertEqual(connection.queries[0][1], (self.owner_id, self.witness_id))

    def test_unaccepted_witness_cannot_load_owner_tasks(self):
        connection = FakeWitnessTasksConnection(time_zone=None)
        with patch("backend.witnesses.get_conn", return_value=connection):
            with self.assertRaises(HTTPException) as raised:
                self.list_today_tasks(self.owner_id, self.witness_id)

        self.assertEqual(raised.exception.status_code, 404)
        self.assertEqual(len(connection.queries), 1)

    @patch("backend.witnesses.smtplib.SMTP_SSL")
    def test_email_contains_requested_message_and_link(self, smtp_ssl):
        settings = SMTPSettings(
            host="smtp.example.com",
            port=465,
            sender="sender@example.com",
            username="sender@example.com",
            password="secret",
            use_ssl=True,
            app_base_url="https://mytime.example.com",
        )
        server = smtp_ssl.return_value.__enter__.return_value
        server.send_message.return_value = {}

        send_invitation_email(settings, "witness@example.com", "Alex")

        message = server.send_message.call_args.args[0]
        plain_text, html_text = message.iter_parts()
        self.assertEqual(message["To"], "witness@example.com")
        self.assertIn(
            "Alex is inviting you to be a witness.",
            plain_text.get_content(),
        )
        self.assertIn(
            "Click here to view invitation: https://mytime.example.com/witnesses.html",
            plain_text.get_content(),
        )
        self.assertIn(
            '<a href="https://mytime.example.com/witnesses.html">Click here to view invitation</a>',
            html_text.get_content(),
        )
        server.login.assert_called_once_with("sender@example.com", "secret")
