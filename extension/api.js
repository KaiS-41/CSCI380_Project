// api.js - the data layer for the popup.

const CONFIG = {
  // Where the backend runs. Start it with: uvicorn backend.main:app --reload
  API_URL: "http://localhost:8000",
  DASHBOARD_URL: "http://localhost:8000",
};

const LOCAL_DEFAULTS = {
  doneKeys: [],
};
let refreshSessionPromise = null;
let pendingMfaSession = null;

// Storage helper: uses chrome.storage when running as an extension,
// and falls back to localStorage if you open popup.html directly in a browser tab to preview it.
const storage = {
  hasChrome() {
    return (
      typeof chrome !== "undefined" && chrome.storage && chrome.storage.local
    );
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
  async remove(key) {
    if (this.hasChrome()) return chrome.storage.local.remove(key);
    localStorage.removeItem(key);
  },
};

async function loadLocal() {
  const session = await storage.get("mytimeAuthSession");
  if (!session) {
    return { ...LOCAL_DEFAULTS, loggedIn: false, user: null, session: null };
  }
  const saved = await storage.get(`mytimeLocal:${session.user.id}`);
  const name =
    session.user.user_metadata?.username || session.user.email || "Account";
  return {
    ...LOCAL_DEFAULTS,
    ...(saved || {}),
    loggedIn: true,
    user: { id: session.user.id, name },
    session,
  };
}

async function saveLocal(local) {
  if (local.user?.id) {
    await storage.set(`mytimeLocal:${local.user.id}`, {
      doneKeys: local.doneKeys,
    });
  }
}

async function getSupabaseConfig() {
  const response = await fetch(`${CONFIG.API_URL}/api/config`);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.detail || `Server error (${response.status})`);
  }
  return data;
}

async function authRequest(
  path,
  payload,
  config,
  accessToken,
  method = "POST",
) {
  const headers = { apikey: config.supabase_anon_key };
  if (method !== "GET") headers["Content-Type"] = "application/json";
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const response = await fetch(`${config.supabase_url}${path}`, {
    method,
    headers,
    ...(method === "GET" ? {} : { body: JSON.stringify(payload) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      data.msg ||
        data.message ||
        data.error_description ||
        data.error ||
        "Supabase sign-in failed.",
    );
  }
  return data;
}

async function getValidSession() {
  const session = await storage.get("mytimeAuthSession");
  if (!session) {
    throw new Error("Please log in to use your schedule.");
  }
  if (session.expires_at > Math.floor(Date.now() / 1000) + 30) {
    return session;
  }
  if (!refreshSessionPromise) {
    refreshSessionPromise = (async () => {
      try {
        const config = await getSupabaseConfig();
        const refreshed = await authRequest(
          "/auth/v1/token?grant_type=refresh_token",
          { refresh_token: session.refresh_token },
          config,
        );
        const updatedSession = {
          ...refreshed,
          expires_at:
            refreshed.expires_at ||
            Math.floor(Date.now() / 1000) + refreshed.expires_in,
        };
        await storage.set("mytimeAuthSession", updatedSession);
        return updatedSession;
      } catch (error) {
        await storage.remove("mytimeAuthSession");
        throw new Error("Your session expired. Please log in again.", {
          cause: error,
        });
      }
    })();
  }
  try {
    return await refreshSessionPromise;
  } finally {
    refreshSessionPromise = null;
  }
}

async function request(path, options = {}) {
  const session = await getValidSession();
  const headers = new Headers(options.headers || {});
  headers.set("Authorization", `Bearer ${session.access_token}`);
  let response;
  try {
    response = await fetch(CONFIG.API_URL + path, { ...options, headers });
  } catch (error) {
    throw new Error("Can't reach the MyTime server. Is the backend running?", {
      cause: error,
    });
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    if (response.status === 401) {
      await storage.remove("mytimeAuthSession");
      throw new Error("Your session expired. Please log in again.");
    }
    if (
      response.status === 403 &&
      data?.detail === "Complete multi-factor authentication to continue."
    ) {
      await storage.remove("mytimeAuthSession");
      throw new Error(
        "Please log in again and complete authenticator verification.",
      );
    }
    throw new Error(
      (data && data.detail) || `Server error (${response.status})`,
    );
  }
  return data;
}

// "14:05" style time in your own time zone.
function hhmm(date) {
  return (
    String(date.getHours()).padStart(2, "0") +
    ":" +
    String(date.getMinutes()).padStart(2, "0")
  );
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
    return {
      loggedIn: false,
      user: local.user,
      calendars: [],
      tasks: [],
      lastSynced: null,
    };
  }

  const [events, calendars] = await Promise.all([
    request("/api/events?include_personal=true"),
    request("/api/calendars?include_personal=true"),
  ]);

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
        fixed: e.imported, // true = from an imported calendar, false = added in MyTime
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

  // US-01: open AI chat with a "plan my day" request typed in, ready to send.
  // The AI chat page (POST /api/ai-calendar/chat) builds the plan and saves it when you click Apply.
  generateDay() {
    const prompt =
      "Plan my day for today. Keep my existing events where they are and fit in time for my goals.";
    this.openDashboard("/ai-chat.html?prompt=" + encodeURIComponent(prompt));
  },

  async logout() {
    const session = await storage.get("mytimeAuthSession");
    let logoutWarning = "";
    if (session) {
      try {
        const config = await getSupabaseConfig();
        await authRequest("/auth/v1/logout", {}, config, session.access_token);
      } catch (error) {
        logoutWarning = error.message;
      }
    }
    await storage.remove("mytimeAuthSession");
    const state = await buildSchedule();
    return { ...state, logoutWarning };
  },

  async login(email, password) {
    const config = await getSupabaseConfig();
    const session = await authRequest(
      "/auth/v1/token?grant_type=password",
      { email, password },
      config,
    );
    // Supabase has no "list factors" endpoint for users. The user record includes them.
    const user = await authRequest(
      "/auth/v1/user",
      null,
      config,
      session.access_token,
      "GET",
    );
    const factors = user.factors ?? [];
    if (!Array.isArray(factors)) {
      throw new Error(
        "Supabase returned an invalid authenticator factor list.",
      );
    }
    const factor = factors.find(
      (item) => item.factor_type === "totp" && item.status === "verified",
    );

    if (!factor) {
      return { mfaSetupRequired: true };
    }
    pendingMfaSession = { config, factorId: factor.id, session };
    return { mfaRequired: true };
  },

  async verifyMfa(code) {
    if (!pendingMfaSession) {
      throw new Error(
        "Please sign in again before entering an authenticator code.",
      );
    }
    const { config, factorId, session } = pendingMfaSession;
    const challenge = await authRequest(
      `/auth/v1/factors/${encodeURIComponent(factorId)}/challenge`,
      {},
      config,
      session.access_token,
    );
    const verifiedSession = await authRequest(
      `/auth/v1/factors/${encodeURIComponent(factorId)}/verify`,
      { challenge_id: challenge.id, code },
      config,
      session.access_token,
    );
    if (!verifiedSession.access_token) {
      throw new Error("Supabase did not return a verified session.");
    }
    const updatedSession = {
      ...session,
      ...verifiedSession,
      expires_at:
        verifiedSession.expires_at ||
        Math.floor(Date.now() / 1000) + verifiedSession.expires_in,
    };
    await storage.set("mytimeAuthSession", updatedSession);
    pendingMfaSession = null;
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
    const destination = new URL(CONFIG.DASHBOARD_URL + path);
    destination.searchParams.set("v", "email-mfa");
    const url = destination.href;
    if (typeof chrome !== "undefined" && chrome.tabs)
      chrome.tabs.create({ url });
    else window.open(url, "_blank");
  },

  openOptions() {
    if (
      typeof chrome !== "undefined" &&
      chrome.runtime &&
      chrome.runtime.openOptionsPage
    ) {
      chrome.runtime.openOptionsPage();
    } else {
      window.open("options.html", "_blank");
    }
  },
};
