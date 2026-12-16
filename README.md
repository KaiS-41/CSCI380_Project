# CSCI380_Project

## Run MyTime locally

You’ll need Python 3.10 or newer and a Supabase project with email/password sign-up enabled.

1. From the repository root, create a virtual environment and install the dependencies.

   ```sh
   python3 -m venv .venv
   source .venv/bin/activate
   python -m pip install -r requirements.txt
   ```

   On Windows PowerShell, use `py -m venv .venv` and `.\.venv\Scripts\Activate.ps1` for the first two commands.

2. Copy [`.env.example`](.env.example) to `.env` in the repository root and fill in these values from your Supabase project.

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | PostgreSQL connection string, including the database password. Use the session pooler connection string if your network cannot reach the direct connection. |
   | `SUPABASE_URL` | Project URL, such as `https://your-project.supabase.co`. Omit the `/rest/v1` suffix. |
   | `SUPABASE_ANON_KEY` | The project’s publishable key or legacy anon key. |

3. Run the entire [`schema.sql`](schema.sql) in the SQL Editor for the same Supabase project. This single script includes email MFA. Back up existing projects first. The upgrade converts `done` to `completed` and `not done` to `pending`. If an event has multiple labels, it keeps only the assignment with the lowest label ID.

4. Start the app from the repository root.

   ```sh
   python -m uvicorn backend.main:app --reload
   ```

5. Open [http://localhost:8000](http://localhost:8000) and create an account or sign in. If Supabase requires email confirmation, confirm your address before signing in.

To import a calendar, use an iCal (`.ics`) URL the server can fetch without signing in. For the optional Chrome extension, keep the server running and load the [`extension/`](extension/) folder using **Load unpacked** in `chrome://extensions` with Developer mode enabled.

## Event email reminders

For an existing installation with event reminders, run [email_reminders.sql](email_reminders.sql)
once in Supabase. New installations include these columns in `schema.sql`.
Use the witness email configuration in `.env` and keep FastAPI running.

In Settings, check Email, choose a lead time, and click Save. Email starts disabled
and the initial lead time is 30 minutes. An event's Default option uses that
setting. A specific time overrides it, and Off silences that event. Browser
reminders still require an explicit event time and an open calendar.

The server checks every 15 seconds. It retries missed reminders until the event
starts, with a five-minute grace period for at-start reminders. It skips completed
and trashed events and records successful delivery for each event start time.

## MyTime AI calendar

Set `OPENAI_API_KEY` in the root `.env` to use OpenAI for AI scheduling.
Set `GEMINI_API_KEY` to enable Gemini when an OpenAI request fails or
when the server has no OpenAI key. A fallback turn sends its chat and calendar
context to Gemini. Restart the server after updating the configuration.
`OPENAI_MODEL` and `GEMINI_MODEL` override the defaults of `gpt-4.1-mini` and
`gemini-3.5-flash-lite`, respectively.

Sign in and open **AI Chat**. Ask to add, move, or remove an event, then
review the affected days in **Schedule preview**. **Apply** saves the changes
in one transaction. The draft stays in the current browser tab and **Undo**
discards it. The first **Show calendar** load creates your **MyTime** calendar.


## Security settings

In **Settings → Security**, choose **App** (default) or **Email**. The choice
saves immediately to your Supabase account and selects the first method shown
at your next password sign-in. You can still switch methods during sign-in.
App setup displays a QR code if you have no verified authenticator. SMS is
unavailable.

Use **Change password** to enter your current password and confirm the new one.
Complete any extra verification requested by Supabase. To enforce current
password verification on the server, enable [Require current password when
changing password](https://supabase.com/docs/guides/auth/password-security)
in the Supabase project.

### Email verification at sign-in

The main schema creates the private email verification table. Configure
the existing SMTP settings in `.env` and set `EMAIL_MFA_SECRET` to a random
server-side secret generated with `python -c "import secrets; print(secrets.token_hex(32))"`.
Restart FastAPI. Keep the secret and SMTP credentials in `.env`.

After signing in with a password, an account with a confirmed email address
can choose **Email → Send email code** on the verification page. Use the
configured SMTP inbox for testing. The code expires after five minutes. MyTime
remembers successful email verification for up to twelve hours in the same
Supabase session. The Chrome extension continues to use authenticator codes.
