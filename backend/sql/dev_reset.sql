-- Development reset only. Deletes all rows in these tables.
-- Run schema.sql next to recreate the tables, then seed_dev.sql for mock data.
DROP TABLE IF EXISTS mytime.witness_access;
DROP TABLE IF EXISTS mytime.schedule_events;
DROP TABLE IF EXISTS mytime.schedule_calendars;
DROP TABLE IF EXISTS mytime.schedules;
DROP TABLE IF EXISTS mytime.users;
