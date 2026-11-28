-- Development reset only. Deletes all rows in these tables.
-- Run schema.sql next to recreate the tables, then seed_dev.sql for mock data.
DROP TABLE IF EXISTS mytime.events;
DROP TABLE IF EXISTS mytime.calendars;
