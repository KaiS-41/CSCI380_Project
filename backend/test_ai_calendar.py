import json
import unittest
from datetime import datetime, timezone
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from backend.ai_calendar import ChatRequest, Change, EventValues, run_chat, run_tool


class CalendarDraftTests(unittest.TestCase):
    def test_move_preserves_existing_event_properties(self):
        original = EventValues(title="Walk", start="2026-12-01T10:00:00-05:00",
                               end="2026-12-01T11:00:00-05:00", location="Park")
        event_id = uuid4()
        change = Change(event_id=event_id, before=original, after=original.moved(
            datetime(2026, 12, 2, 15, tzinfo=timezone.utc)))
        self.assertEqual(change.status, "moved")
        self.assertEqual(change.after.location, "Park")
        self.assertEqual(change.after.end.hour, 16)

    def test_rejects_naive_or_backwards_times(self):
        for start, end in [
            ("2026-12-01T10:00:00", "2026-12-01T11:00:00"),
            ("2026-12-01T11:00:00Z", "2026-12-01T10:00:00Z"),
        ]:
            with self.assertRaises(ValueError):
                EventValues(title="Walk", start=start, end=end)

    def test_imported_event_is_readable_but_cannot_be_staged_for_removal(self):
        event_id, user_id = uuid4(), uuid4()
        zone = ZoneInfo("America/New_York")
        event = EventValues(title="Imported meeting", start="2026-12-01T15:00:00Z",
                            end="2026-12-01T16:00:00Z")
        changes, editable = {}, {}
        with patch("backend.ai_calendar.schedule_rows", return_value=[{
            **event.model_dump(), "event_id": event_id, "imported": True, "calendar": "Work",
        }]):
            result = run_tool("read_schedule", {"start_date": "2026-12-01", "end_date": "2026-12-01"},
                              user_id, zone, changes, editable)
        self.assertEqual(result["events"][0]["event_id"], str(event_id))
        with self.assertRaisesRegex(ValueError, "cannot be moved or removed"):
            run_tool("remove_event", {"event_id": event_id}, user_id, zone, changes, editable)
        self.assertEqual(changes, {})

    def test_removing_a_staged_addition_discards_it(self):
        changes, editable = {}, {}
        user_id, zone = uuid4(), ZoneInfo("America/New_York")
        added = run_tool("add_event", {"title": "Walk", "start": "2026-12-01T15:00:00Z",
                                       "end": "2026-12-01T16:00:00Z"},
                         user_id, zone, changes, editable)
        run_tool("remove_event", {"event_id": added["event_id"]}, user_id, zone, changes, editable)
        self.assertEqual(changes, {})

    def test_chat_sends_saved_goals_and_prior_turns_and_prompts_to_apply(self):
        user_id = uuid4()
        chat = ChatRequest(timezone="UTC", messages=[
            {"role": "user", "content": "I prefer mornings."},
            {"role": "assistant", "content": "Mornings work."},
            {"role": "user", "content": "Schedule time for my goals."},
        ])
        goal = {"title": "Practice piano", "hours": 2, "priority": "high",
                "notes": "Practice scales first.", "target_date": None}
        scheduling = {"time_zone": "America/New_York", "windows": [
            {"weekday": 3, "start_local": "09:00:00", "end_local": "17:00:00"},
        ]}
        add_event = {"type": "function_call", "name": "add_event", "call_id": "call_1",
                     "arguments": json.dumps({"title": "Practice piano", "start": "2026-12-02T09:00:00Z",
                                              "end": "2026-12-02T11:00:00Z"})}
        reply = {"type": "message", "content": [{"type": "output_text", "text": "I made a preview."}]}
        with (patch("backend.ai_calendar.active_goals", return_value=[goal]) as goals,
              patch("backend.ai_calendar.saved_scheduling", return_value=scheduling) as preferences,
              patch("backend.ai_calendar.schedule_rows", return_value=[]),
              patch("backend.ai_calendar.httpx.Client.post") as post):
            response = post.return_value
            response.json.side_effect = [{"output": [add_event]}, {"output": [reply]}]
            result = run_chat(chat, user_id, ZoneInfo("UTC"), "test-key")

        goals.assert_called_once_with(user_id)
        preferences.assert_called_once_with(user_id)
        inputs = post.call_args_list[-1].kwargs["json"]["input"]
        context = json.loads(inputs[0]["content"])
        self.assertIn(goal, context["saved_goals"])
        self.assertEqual(context["scheduling"], scheduling)
        self.assertEqual(inputs[1:4], [message.model_dump() for message in chat.messages])
        self.assertEqual(result["preview"][0]["status"], "added")
        self.assertIn("click Apply", result["reply"])

    def test_generated_events_start_unlabeled_and_accept_an_owned_label(self):
        user_id, label_id = uuid4(), uuid4()
        zone = ZoneInfo("UTC")
        changes = {}
        added = run_tool("add_event", {"title": "Practice piano", "start": "2026-12-02T09:00:00Z",
                                       "end": "2026-12-02T10:00:00Z"}, user_id, zone, changes, {})
        event_id = next(iter(changes))
        self.assertIsNone(changes[event_id].label_id)
        label = {"label_id": label_id, "name": "Music", "notes": None, "color": "#5145BD"}
        with patch("backend.ai_calendar.available_labels", return_value=[label]) as load:
            result = run_tool("list_labels", {}, user_id, zone, changes, {})
            self.assertEqual(result["labels"][0]["label_id"], str(label_id))
            with self.assertRaisesRegex(ValueError, "label is unavailable"):
                run_tool("label_event", {"event_id": added["event_id"], "label_id": uuid4()},
                         user_id, zone, changes, {})
            run_tool("label_event", {"event_id": added["event_id"], "label_id": label_id},
                     user_id, zone, changes, {})
            self.assertEqual(changes[event_id].label_id, label_id)
            load.assert_called_with(user_id)

        run_tool("move_event", {"event_id": event_id, "start": "2026-12-02T11:00:00Z"},
                 user_id, zone, changes, {})
        self.assertEqual(changes[event_id].label_id, label_id)
        run_tool("label_event", {"event_id": event_id, "label_id": None},
                 user_id, zone, changes, {})
        self.assertIsNone(changes[event_id].label_id)
