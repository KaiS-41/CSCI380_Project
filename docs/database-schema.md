# MyTime database schema

Each user owns one schedule with a pair of calendars. The dashboard shows the **actual calendar on the left** and the **theoretical calendar on the right**. Either calendar can start empty. The schedule's `session_id` identifies the sharing session that controls access to its events.

[Open the draw.io entity-relationship diagram](database-schema.drawio.html).

## Calendar pairing

- Require `CALENDAR.kind` to be `actual` or `theoretical` and enforce `UNIQUE (schedule_id, kind)`. Create both calendar rows when the schedule is created. Together these rules give each schedule one calendar of each kind.
- Both calendars use the same event structure. Pairing is at the calendar level. The theoretical calendar can propose a different number of events, and generating or revising it preserves the actual calendar's imported events.

## Ownership and access

- **Ownership.** `SCHEDULE.owner_user_id` is required and unique. Create the user and their schedule in one transaction to give every user exactly one schedule.
- **Session scope.** An event inherits its session through its calendar and schedule. Every event lookup, including a lookup by event ID, must match the event's schedule to the requested `session_id` and authorize the authenticated user for that session. The sharing session ID and the user's login session are separate values.
- **Owner.** The schedule owner can view both calendars, revise the theoretical calendar, and grant or revoke witness access.
- **Witness.** `WITNESS_ACCESS.session_id` references `SCHEDULE.session_id`. Its composite primary key allows one grant per witness per session. Witnesses have read-only access to events the owner marks `visible_to_witnesses`, which defaults to `false`. Under FR-08 in `GROUP_3.md`, the witness dashboard returns only the item ID, priority score, and completion status. Use that same field list for witness detail responses. The US-06 countdown is excluded because it would reveal timing information.

FastAPI must enforce these rules on every event request. A session ID identifies which schedule to check. Authorization comes from the authenticated user's ownership or matching witness grant.
