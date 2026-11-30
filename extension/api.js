// api.js - the data layer for the popup.
// Calendar events come from our FastAPI backend (Kai's importer), which saves them in Supabase.
// Login state and which events you marked done are still saved only in this browser for now.

const CONFIG = {
  // Where the backend runs. Start it with: uvicorn backend.main:app --reload
  API_URL: "http://localhost:8000",
  DASHBOARD_URL: "http://localhost:8000",
};

// Things the backend doesn't store yet (no accounts or "done" field in the database).
const LOCAL_DEFAULTS = {
  loggedIn: true,
  user: { name: "Mehak" },
  doneKeys: [],
};

// Storage helper: uses chrome.storage when running as an extension,
// and falls back to localStorage if you open popup.html directly in a browser tab to preview it.
const storage = {
  hasChrome() {
    return typeof chrome !== "undefined" && chrome.storage && chrome.storage.local;
  },
  async get(key) {
    if (this.hasChrome()) {
      const result = await chrome.storage.local.get(key);
      return result[key];
    }
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : undefined;
  },
  async set(key, value) {
    if (this.hasChrome()) return chrome.storage.local.set({ [key]: value });
    localStorage.setItem(key, JSON.stringify(value));
  },
};

async function loadLocal() {
  const saved = await storage.get("mytimeLocal");
  return { ...LOCAL_DEFAULTS, ...(saved || {}) };
}

async function saveLocal(local) {
  await storage.set("mytimeLocal", local);
}

// Call the backend and return the JSON. Throws an Error with a readable message if it fails.
async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(CONFIG.API_URL + path, options);
  } catch {
    throw new Error("Can't reach the MyTime server. Is the backend running?");
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    throw new Error((data && data.detail) || `Server error (${response.status})`);
  }
  return data;
}

// "14:05" style time in your own time zone.
function hhmm(date) {
  return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
}

function isToday(date) {
  const now = new Date();
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

// The backend doesn't send an event id, so build one from the calendar, start time and title.
function eventKey(event) {
  return `${event.source_id}|${event.start}|${event.title}`;
}

// Turn the backend's events into the popup's task list for today.
async function buildSchedule() {
  const local = await loadLocal();
  if (!local.loggedIn) {
    return { loggedIn: false, user: local.user, calendars: [], tasks: [], lastSynced: null };
  }

  const [events, calendars] = await Promise.all([request("/api/events"), request("/api/calendars")]);

  const tasks = events
    .filter((e) => !e.all_day && isToday(new Date(e.start)))
    .map((e) => {
      const start = new Date(e.start);
      const end = new Date(e.end);
      return {
        id: eventKey(e),
        title: e.title,
        start: hhmm(start),
        end: isToday(end) ? hhmm(end) : "23:59", // events that run past midnight end at 23:59 today
        priority: "",
        fixed: true, // it came from your calendar
        done: local.doneKeys.includes(eventKey(e)),
      };
    });

  return {
    loggedIn: true,
    user: local.user,
    calendars: calendars.map((c) => c.name),
    lastSynced: Date.now(),
    tasks,
  };
}

const api = {
  // Everything the popup needs: GET /api/events and GET /api/calendars
  async getSchedule() {
    return buildSchedule();
  },

  // NFR-04: re-load calendar data when the popup opens or Refresh is clicked
  async refreshCalendar() {
    return buildSchedule();
  },

  // Saved in this browser until the database has a "done" column
  async markDone(taskId) {
    const local = await loadLocal();
    if (!local.doneKeys.includes(taskId)) local.doneKeys.push(taskId);
    await saveLocal(local);
    return buildSchedule();
  },

  // TODO backend: call the AI endpoint when it exists (POST /api/schedules/generate)
  async generateDay() {
    return buildSchedule();
  },

  async logout() {
    const local = await loadLocal();
    local.loggedIn = false;
    await saveLocal(local);
    return buildSchedule();
  },

  // Demo only until account setup is done on the backend
  async demoLogin() {
    const local = await loadLocal();
    local.loggedIn = true;
    await saveLocal(local);
    return buildSchedule();
  },

  // POST /api/import: the backend downloads the iCal link and saves its events. Returns { calendar, imported }
  async importCalendar(icalUrl) {
    return request("/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: icalUrl }),
    });
  },

  // GET /api/calendars: [{ source_id, name, imported_at }]
  async listCalendars() {
    return request("/api/calendars");
  },

  // Open a page of the web app in a new tab.
  openDashboard(path = "") {
    const url = CONFIG.DASHBOARD_URL + path;
    if (typeof chrome !== "undefined" && chrome.tabs) chrome.tabs.create({ url });
    else window.open(url, "_blank");
  },

  openOptions() {
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    } else {
      window.open("options.html", "_blank");
    }
  },
};