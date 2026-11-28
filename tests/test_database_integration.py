import os
import unittest
from contextlib import nullcontext
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException
from fastapi.testclient import TestClient
from psycopg.rows import dict_row

from backend import main
from backend.db import connect


class DatabaseIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.conn = self.enterContext(connect())
        self.enterContext(self.conn.transaction(force_rollback=True))
        self.conn.row_factory = dict_row
        self.enterContext(patch.object(main, "connect", return_value=nullcontext(self.conn)))
        token = uuid4().hex
        self.enterContext(patch.dict(os.environ, {"MYTIME_INTERNAL_API_TOKEN": token}))
        self.client = self.enterContext(TestClient(main.app, headers={"Authorization": f"Bearer {token}"}))
        self.user = self.conn.execute(
            "INSERT INTO mytime.users (email, display_name) VALUES (%s, %s) RETURNING *",
            (f"{uuid4()}@example.invalid", "Integration Test"),
        ).fetchone()
        self.user_id = self.user["user_id"]
        self.schedule = self.conn.execute(
            "SELECT * FROM mytime.schedules WHERE owner_user_id = %s", (self.user_id,)
        ).fetchone()
        self.schedule_id = self.schedule["schedule_id"]
        self.events_url = f"/api/schedules/{self.schedule_id}/events"
        self.event_payload = {
            "user_id": str(self.user_id),
            "title": "Integration Test Event",
            "starts_at": "2030-01-01T12:00:00Z",
            "ends_at": "2030-01-01T13:00:00Z",
        }

    def test_get_user(self):
        response = self.client.get(f"/api/users/{self.user_id}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), dict(self.user, user_id=str(self.user_id)))
        response = self.client.get(f"/api/users/{uuid4()}")
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()["detail"], "User does not exist")

    def test_retrieve_schedule(self):
        result = main.retrieve_schedule(self.schedule_id, self.user_id)
        self.assertEqual(result["schedule_id"], self.schedule_id)
        self.assertEqual(result["calendar"]["kind"], "actual")
        self.assertEqual(result["events"], [])
        with self.assertRaises(HTTPException) as invalid_user:
            main.retrieve_schedule(self.schedule_id, uuid4())
        self.assertEqual(invalid_user.exception.status_code, 404)
        self.assertEqual(invalid_user.exception.detail, "User does not exist")
        with self.assertRaises(HTTPException) as missing_schedule:
            main.retrieve_schedule(uuid4(), self.user_id)
        self.assertEqual(missing_schedule.exception.status_code, 404)
        self.assertEqual(missing_schedule.exception.detail, "Schedule does not exist")

    def test_retrieve_theoretical_schedule(self):
        result = main.retrieve_theoretical_schedule(self.schedule_id, self.user_id)
        self.assertEqual(result["schedule_id"], self.schedule_id)
        self.assertEqual(result["calendar"]["kind"], "theoretical")
        self.assertEqual(result["events"], [])
        with self.assertRaises(HTTPException) as invalid_user:
            main.retrieve_theoretical_schedule(self.schedule_id, uuid4())
        self.assertEqual(invalid_user.exception.status_code, 404)
        self.assertEqual(invalid_user.exception.detail, "User does not exist")
        with self.assertRaises(HTTPException) as missing_schedule:
            main.retrieve_theoretical_schedule(uuid4(), self.user_id)
        self.assertEqual(missing_schedule.exception.status_code, 404)
        self.assertEqual(missing_schedule.exception.detail, "Schedule does not exist")

    def test_has_witness_access(self):
        witness = self.conn.execute(
            "INSERT INTO mytime.users (email, display_name) VALUES (%s, %s) RETURNING user_id",
            (f"{uuid4()}@example.invalid", "Witness"),
        ).fetchone()["user_id"]
        self.assertFalse(main.has_witness_access(self.schedule_id, witness))
        self.conn.execute(
            "INSERT INTO mytime.witness_access (session_id, witness_user_id) VALUES (%s, %s)",
            (self.schedule["session_id"], witness),
        )
        self.assertTrue(main.has_witness_access(self.schedule_id, witness))
        self.assertFalse(main.has_witness_access(self.schedule_id, self.user_id))

    def test_schedule_event(self):
        response = self.client.post(self.events_url, json=self.event_payload)
        self.assertEqual(response.status_code, 201)
        event_id = response.json()["event_id"]
        stored = self.conn.execute(
            """
            SELECT e.title, c.schedule_id, c.kind
            FROM mytime.schedule_events e
            JOIN mytime.schedule_calendars c USING (calendar_id)
            WHERE e.event_id = %s
            """,
            (event_id,),
        ).fetchone()
        self.assertEqual(stored, {
            "title": "Integration Test Event",
            "schedule_id": self.schedule_id,
            "kind": "actual",
        })
        self.assertEqual(str(main.retrieve_schedule(self.schedule_id, self.user_id)["events"][0]["event_id"]), event_id)
        self.assertEqual(main.retrieve_theoretical_schedule(self.schedule_id, self.user_id)["events"], [])

    def test_cross_user_access(self):
        other_user = self.conn.execute(
            "INSERT INTO mytime.users (email, display_name) VALUES (%s, %s) RETURNING user_id",
            (f"{uuid4()}@example.invalid", "Other User"),
        ).fetchone()["user_id"]

        for retrieve in (main.retrieve_schedule, main.retrieve_theoretical_schedule):
            with self.subTest(method=retrieve.__name__):
                with self.assertRaises(HTTPException) as denied:
                    retrieve(self.schedule_id, other_user)
                self.assertEqual(denied.exception.status_code, 403)

        for kind in ("actual", "theoretical"):
            with self.subTest(kind=kind):
                response = self.client.post(
                    self.events_url, json=dict(self.event_payload, user_id=str(other_user), kind=kind)
                )
                self.assertEqual(response.status_code, 404)
        self.assertEqual(main.retrieve_schedule(self.schedule_id, self.user_id)["events"], [])
        self.assertEqual(main.retrieve_theoretical_schedule(self.schedule_id, self.user_id)["events"], [])

    def test_schedule_theoretical_event(self):
        response = self.client.post(self.events_url, json=dict(self.event_payload, kind="theoretical"))
        self.assertEqual(response.status_code, 201)
        event_id = response.json()["event_id"]
        theoretical = main.retrieve_theoretical_schedule(self.schedule_id, self.user_id)
        self.assertEqual([str(event["event_id"]) for event in theoretical["events"]], [event_id])
        self.assertEqual(main.retrieve_schedule(self.schedule_id, self.user_id)["events"], [])

    def test_reject_invalid_event_end_time(self):
        for ends_at in (self.event_payload["starts_at"], "2030-01-01T11:59:59Z"):
            with self.subTest(ends_at=ends_at):
                response = self.client.post(self.events_url, json=dict(self.event_payload, ends_at=ends_at))
                self.assertEqual(response.status_code, 422)
                self.assertEqual(response.json()["detail"], "Event end must be after its start")
        self.assertEqual(main.retrieve_schedule(self.schedule_id, self.user_id)["events"], [])
        self.assertEqual(main.retrieve_theoretical_schedule(self.schedule_id, self.user_id)["events"], [])
