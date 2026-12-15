import json
import unittest
from datetime import datetime, timezone
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

import httpx
from fastapi import FastAPI

from backend.ai_calendar import ChatRequest, Change, EventValues, ai_calendar_router, run_chat, run_tool


class CalendarChatRouteTests(unittest.IsolatedAsyncioTestCase):
    async def test_rejected_openai_key_returns_a_configuration_error(self):
        app = FastAPI()
        app.include_router(ai_calendar_router(uuid4))
        provider_response = httpx.Response(
            401,
            request=httpx.Request("POST", "https://api.openai.com/v1/responses"),
            json={"error": {
                "message": "Expired API key: fake-expired-key",
                "type": "invalid_request_error",
                "code": "expired_secret_key",
                "param": None,
            }},
        )
        with (patch.dict("os.environ", {"OPENAI_API_KEY": "fake-expired-key", "GEMINI_API_KEY": ""}),
              patch("backend.ai_calendar.active_goals", return_value=[]),
              patch("backend.ai_calendar.saved_scheduling", return_value={"windows": []}),
              patch("backend.ai_calendar.httpx.Client.post", return_value=provider_response)):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                response = await client.post("/api/ai-calendar/chat", json={
                    "timezone": "UTC",
                    "messages": [{"role": "user", "content": "Plan my day."}],
                })

        self.assertEqual(response.status_code, 503)
        self.assertIn("OpenAI API key", response.json()["detail"])
        self.assertNotIn("fake-expired-key", response.text)

    async def test_gemini_retries_a_failed_openai_turn_from_the_original_draft(self):
        app = FastAPI()
        app.include_router(ai_calendar_router(uuid4))
        start, end = "2026-12-02T15:00:00Z", "2026-12-02T15:30:00Z"
        openai = httpx.Request("POST", "https://api.openai.com/v1/responses")
        gemini = httpx.Request(
            "POST", "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent"
        )
        openai_call = {"type": "function_call", "name": "add_event", "call_id": "openai-add",
                       "arguments": json.dumps({"title": "OpenAI reading", "start": start, "end": end})}
        gemini_content = {"role": "model", "parts": [
            {"functionCall": {"name": "read_schedule", "id": "gemini-read", "args": {
                "start_date": "2026-12-02", "end_date": "2026-12-02",
            }}, "thoughtSignature": "gemini-test-signature"},
            {"functionCall": {"name": "add_event", "id": "gemini-add", "args": {
                "title": "Gemini reading", "start": start, "end": end,
            }}},
        ]}
        responses = [
            httpx.Response(200, request=openai, json={"output": [openai_call]}),
            httpx.Response(401, request=openai, json={"error": {"code": "expired_secret_key"}}),
            httpx.Response(200, request=gemini, json={"candidates": [{"content": gemini_content}]}),
            httpx.Response(200, request=gemini, json={"candidates": [{"content": {
                "role": "model", "parts": [{"text": "I added a reading block to your preview."}],
            }}]}),
        ]
        original_id = str(uuid4())
        draft = {"changes": [{"event_id": original_id, "before": None, "after": {
            "title": "Walk", "start": "2026-12-02T14:00:00Z", "end": "2026-12-02T14:30:00Z",
        }}]}
        keys = {"OPENAI_API_KEY": "openai-test-key", "GEMINI_API_KEY": "gemini-test-key",
                "GEMINI_MODEL": "gemini-test"}
        with (patch.dict("os.environ", keys),
              patch("backend.ai_calendar.active_goals", return_value=[]),
              patch("backend.ai_calendar.saved_scheduling", return_value={"windows": []}),
              patch("backend.ai_calendar.schedule_rows", return_value=[]),
              patch("backend.ai_calendar.httpx.Client.post", side_effect=responses) as post):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                response = await client.post("/api/ai-calendar/chat", json={
                    "timezone": "UTC",
                    "messages": [{"role": "user", "content": "Add a reading block."}],
                    "draft": draft,
                })

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual([change["after"]["title"] for change in result["draft"]["changes"]],
                         ["Walk", "Gemini reading"])
        self.assertEqual(result["draft"]["changes"][0]["event_id"], original_id)
        self.assertIn("click Apply", result["reply"])
        self.assertEqual([call.args[0] for call in post.call_args_list], [str(openai.url)] * 2 + [str(gemini.url)] * 2)
        contents = post.call_args_list[-1].kwargs["json"]["contents"]
        self.assertEqual(contents[-2], gemini_content)
        tool_results = [part["functionResponse"] for part in contents[-1]["parts"]]
        self.assertEqual([result["id"] for result in tool_results], ["gemini-read", "gemini-add"])
        self.assertEqual([event["title"] for event in tool_results[0]["response"]["events"]], ["Walk"])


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

    def test_chat_revises_a_proposed_idea_in_place(self):
        event_id, label_id, other_id = uuid4(), uuid4(), uuid4()
        walk = {"title": "Walk", "start": "2026-12-02T15:00:00Z", "end": "2026-12-02T15:30:00Z",
                "location": "Home"}
        chat = ChatRequest(timezone="UTC", messages=[
            {"role": "user", "content": "Swap the walk for something indoors."},
        ], draft={"changes": [
            {"event_id": event_id, "before": None, "after": walk, "label_id": label_id},
            {"event_id": other_id, "before": None, "after": {
                "title": "Call Sam", "start": "2026-12-02T16:00:00Z", "end": "2026-12-02T16:30:00Z",
            }},
        ]})
        revision = {"type": "function_call", "name": "revise_draft_event", "call_id": "revision",
                    "arguments": json.dumps({"event_id": str(event_id), "title": "Read a chapter"})}
        reply = {"type": "message", "content": [{"type": "output_text", "text": "I swapped the walk for reading."}]}
        with (patch("backend.ai_calendar.active_goals", return_value=[]),
              patch("backend.ai_calendar.saved_scheduling", return_value={"windows": []}),
              patch("backend.ai_calendar.schedule_rows", return_value=[]),
              patch("backend.ai_calendar.available_labels", return_value=[]),
              patch("backend.ai_calendar.httpx.Client.post") as post):
            post.return_value.json.side_effect = [{"output": [revision]}, {"output": [reply]}]
            result = run_chat(chat, uuid4(), ZoneInfo("UTC"), "test-key")

        revised, other = result["draft"]["changes"]
        self.assertEqual(revised["event_id"], str(event_id))
        self.assertEqual(revised["after"], {**walk, "title": "Read a chapter", "all_day": False})
        self.assertEqual(revised["label_id"], str(label_id))
        self.assertEqual(other, chat.draft.changes[1].model_dump(mode="json"))
        context = json.loads(post.call_args_list[0].kwargs["json"]["input"][0]["content"])
        self.assertEqual(context["draft"]["changes"][0]["event_id"], str(event_id))

    def test_blocking_question_keeps_the_previous_draft_and_is_the_entire_reply(self):
        event = {"title": "Walk", "start": "2026-12-02T15:00:00Z", "end": "2026-12-02T15:30:00Z"}
        chat = ChatRequest(timezone="UTC", messages=[
            {"role": "user", "content": "Plan workout time around my required work shift."},
        ], draft={"changes": [{"event_id": uuid4(), "before": None, "after": event}]})
        add = {"type": "function_call", "name": "add_event", "call_id": "add",
               "arguments": json.dumps({**event, "title": "Workout"})}
        question = "What time does your work shift start and end?"
        ask = {"type": "function_call", "name": "ask_user", "call_id": "ask",
               "arguments": json.dumps({"question": question})}
        recap = {"type": "message", "content": [{"type": "output_text", "text": "Here is your schedule recap."}]}
        with (patch("backend.ai_calendar.active_goals", return_value=[]),
              patch("backend.ai_calendar.saved_scheduling", return_value={"windows": []}),
              patch("backend.ai_calendar.schedule_rows", return_value=[]),
              patch("backend.ai_calendar.httpx.Client.post") as post):
            post.return_value.json.side_effect = [{"output": [add]}, {"output": [recap, ask]}, {"output": [recap]}]
            result = run_chat(chat, uuid4(), ZoneInfo("UTC"), "test-key")

        self.assertEqual(result["reply"], question)
        self.assertEqual(result["draft"], chat.draft.model_dump(mode="json"))
        self.assertEqual(post.call_count, 2)

    def test_unchanged_draft_does_not_repeat_the_apply_reminder(self):
        chat = ChatRequest(timezone="UTC", messages=[{"role": "user", "content": "Thanks!"}],
                           draft={"changes": [{"event_id": uuid4(), "before": None, "after": {
                               "title": "Walk", "start": "2026-12-02T15:00:00Z", "end": "2026-12-02T15:30:00Z",
                           }}]})
        reply = {"type": "message", "content": [{"type": "output_text", "text": "You're welcome."}]}
        with (patch("backend.ai_calendar.active_goals", return_value=[]),
              patch("backend.ai_calendar.saved_scheduling", return_value={"windows": []}),
              patch("backend.ai_calendar.schedule_rows", return_value=[]),
              patch("backend.ai_calendar.httpx.Client.post") as post):
            post.return_value.json.return_value = {"output": [reply]}
            result = run_chat(chat, uuid4(), ZoneInfo("UTC"), "test-key")

        self.assertEqual(result["reply"], "You're welcome.")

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
