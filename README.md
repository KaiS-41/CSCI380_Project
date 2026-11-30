# CSCI380_Project


RUN "pip install -r requirements.txt" to install all reqs onto machine.

## Initialize the database and start MyTime

From the repo root, set `DATABASE_URL` for the database you want to use. For schema-only initialization, run:

```powershell
python -m backend.start --mode prod
```

For a disposable development database, run:

```powershell
python -m backend.start --mode dev --reload
```

**Dev mode drops the user, schedule, schedule calendar, schedule event, and witness grant tables before recreating them and loading mock data.** Use a development database URL. The launcher runs initialization in one transaction before Uvicorn starts. Uvicorn reloads do not rerun the SQL. To start the app against an already initialized database, run `python -m uvicorn backend.main:app`.

# Importer

Use /importer.html for now to test/run. 

Make sure: schedule is public available in settings such as google calendar. Use the link containing .ics
