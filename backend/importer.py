"""Download an iCal link and turn it into a list of events (all times in UTC)."""
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

import httpx
import icalendar
import recurring_ical_events

MAX_BYTES = 5 * 1024 * 1024     # Var for max byte allolwed to download to make sure no issues 

def normalize_url(url: str) -> str:
    url = url.strip()
    if url.startswith("webcal://"):
        url = "https://" + url[len("webcal://"):]
    if urlparse(url).scheme not in ("http", "https"):
        raise ValueError("Please enter a link starting with https:// or webcal://")
    return url


def fetch_ics(url: str) -> bytes:
    # Checks if URL is valid and size of file and timeout
    with httpx.stream("GET", url, timeout=20, follow_redirects=True) as r:
        r.raise_for_status()
        data = b""
        for chunk in r.iter_bytes():
            data += chunk
            if len(data) > MAX_BYTES:
                raise ValueError("That calendar url is too large. Only allowes 5 MB.")
    return data


def _to_utc(value):
    """Return (utc datetime, is_all_day) for a date or datetime from the file."""
    if isinstance(value, datetime):
        if value.tzinfo is None:               # "floating" time: assume UTC
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc), False
    return datetime(value.year, value.month, value.day, tzinfo=timezone.utc), True


# int is how many days ahead to account for recurring events. Currently 150.
def parse_events(ics_bytes: bytes, days: int = 1150):
    """Return (calendar_name, events). Repeating events are expanded."""
    try:
        cal = icalendar.Calendar.from_ical(ics_bytes)
    except Exception:
        raise ValueError("Invalid iCal file.")

    name = str(cal.get("X-WR-CALNAME") or "Imported calendar")

    start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    end = start + timedelta(days=days)

    events = []
    for ev in recurring_ical_events.of(cal).between(start, end):
        s, all_day = _to_utc(ev.get("DTSTART").dt)
        e_raw = ev.get("DTEND")
        e = _to_utc(e_raw.dt)[0] if e_raw else s
        events.append({
            "uid": str(ev.get("UID", "")),
            "title": str(ev.get("SUMMARY", "(no title)")),
            "start_utc": s,
            "end_utc": e,
            "all_day": all_day,
            "location": str(ev.get("LOCATION", "")) or None,
        })
    return name, events
