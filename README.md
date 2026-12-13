# CSCI380_Project


RUN "pip install -r requirements.txt" to install all reqs onto machine.


Make sure: schedule is public available in settings such as google calendar. Use the link containing .ics

## MyTime AI calendar

Run the updated `schema.sql` against the application's PostgreSQL database and
set `OPENAI_API_KEY` in the backend's `.env`. Set `OPENAI_MODEL` to override
the default `gpt-4.1-mini`.

Sign in and open **AI Chat**. Ask to add, move, or remove an event, then
review the affected days in **Schedule preview**. **Apply** saves the changes
in one transaction. The draft stays in the current browser tab and **Undo**
discards it. The first **Show calendar** load creates your **MyTime** calendar.

