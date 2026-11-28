# Database integration tests

Set `DATABASE_URL` to an initialized PostgreSQL database, such as the Supabase
session pooler URL, then run from the repository root:

```powershell
python -m unittest discover -s tests -v
```

The tests call FastAPI in process and run SQL against the configured database.
Each case creates its own data inside a transaction that rolls back at the end.

| Test | What it checks |
| --- | --- |
| `test_get_user` | Inserts a user, verifies HTTP 200 and the returned user fields, then verifies HTTP 404 for a missing user. |
| `test_retrieve_schedule` | Retrieves the owner's actual calendar and empty event list. An unknown user and a missing schedule each raise HTTP 404 with distinct messages. |
| `test_retrieve_theoretical_schedule` | Retrieves the owner's theoretical calendar and empty event list. An unknown user and a missing schedule each raise HTTP 404 with distinct messages. |
| `test_has_witness_access` | Verifies that access is false before a witness grant, true after the grant, and false for a different user without a grant. |
| `test_schedule_event` | Posts an event, expects HTTP 201, and verifies the returned event ID in PostgreSQL and in the actual schedule. The theoretical schedule stays empty. |
| `test_cross_user_access` | Verifies a second existing user gets 403 from both schedule getters and 404 when posting to either calendar. Both calendars remain empty. |
| `test_schedule_theoretical_event` | Posts a theoretical event, expects HTTP 201, and checks that its ID appears in the theoretical schedule while the actual calendar stays empty. |
| `test_reject_invalid_event_end_time` | Expects HTTP 422 when the end equals or precedes the start and verifies both calendars remain empty. |

## API configuration

For calls outside the tests, set `MYTIME_INTERNAL_API_TOKEN` on the server and
send it as `Authorization: Bearer <token>` to
`GET /api/users/{user_id}` and `POST /api/schedules/{schedule_id}/events`.
The token is a server-to-server credential for trusted callers. The event
request accepts `user_id`, `title`, `starts_at`, `ends_at`, and optional
`kind` (`actual` by default). Timestamps must include a time zone, and
`user_id` must match the schedule owner. The three other methods are called
from Python. Schedule and witness methods take a schedule UUID and a user UUID.

## Future coverage

- **Witness revocation and schedule scope.** Grant access to one schedule, verify the grant does not apply to another schedule, then revoke it and verify access is false.
- **Internal API token enforcement.** Call both HTTP endpoints with missing and incorrect tokens. Expect HTTP 401 and confirm that the event request creates no row.
