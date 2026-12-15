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


## Email verification at sign-in

Run `email_mfa.sql` once against the local Supabase database using Studio's SQL
Editor. Use the Supabase Postgres connection for the FastAPI backend. Configure
the existing SMTP settings in `.env` and set `EMAIL_MFA_SECRET` to a random
server-side secret generated with `python -c "import secrets; print(secrets.token_hex(32))"`.
Restart FastAPI. Keep the secret and SMTP credentials in `.env`.

After signing in with a password, an account with a confirmed email address
can choose **Email → Send email code** on the verification page. Use the
configured SMTP inbox for testing. The code expires after five minutes. MyTime
remembers successful email verification for up to twelve hours in the same
Supabase session. The Chrome extension continues to use authenticator codes.
