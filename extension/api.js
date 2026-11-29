// api.js - the data layer for the popup.
// Right now it uses fake (mock) data saved in chrome.storage so the UI works on its own.
// When your backend is ready, replace the bodies of these functions with fetch() calls.
// popup.js only calls these functions, so it will not need to change.

const CONFIG = {
  // Change this to your web app's address once it is running or deployed.
  DASHBOARD_URL: "http://localhost:8000",
};

const MOCK_DATA = {
  loggedIn: true,
  user: { name: "Mehak" },
  calendars: ["Personal", "School"],
  lastSynced: null,
  tasks: [
    { id: 1, title: "Study: Theory of Computation", start: "08:00", end: "09:00", priority: "High", fixed: false, done: true },
    { id: 2, title: "CSCI 380 Lecture", start: "09:00", end: "10:15", priority: "", fixed: true, done: true },
    { id: 3, title: "Reply to emails", start: "10:15", end: "10:30", priority: "Low", fixed: false, done: true },
    { id: 4, title: "Project: SRS diagrams", start: "10:30", end: "12:00", priority: "High", fixed: false, done: false },
    { id: 5, title: "Lunch with team", start: "12:00", end: "12:45", priority: "", fixed: true, done: false },
    { id: 6, title: "Grocery run", start: "13:00", end: "13:45", priority: "Medium", fixed: false, done: false },
    { id: 7, title: "Gym", start: "18:30", end: "19:30", priority: "Medium", fixed: false, done: false },
  ],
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

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function loadData() {
  let data = await storage.get("mytime");
  if (!data) {
    data = structuredClone(MOCK_DATA);
    await storage.set("mytime", data);
  }
  return data;
}

async function saveData(data) {
  await storage.set("mytime", data);
  return data;
}

const api = {
  // Get everything the popup needs.
  // TODO backend: GET `${CONFIG.DASHBOARD_URL}/api/schedule/today`
  async getSchedule() {
    return loadData();
  },

  // Re-sync Google Calendar (NFR-04: refresh when the popup opens).
  // TODO backend: POST `${CONFIG.DASHBOARD_URL}/api/calendar/sync`
  async refreshCalendar() {
    await wait(500); // pretend network delay
    const data = await loadData();
    data.lastSynced = Date.now();
    return saveData(data);
  },

  // Mark one task as done.
  // TODO backend: PATCH `${CONFIG.DASHBOARD_URL}/api/tasks/${taskId}` with { done: true }
  async markDone(taskId) {
    const data = await loadData();
    const task = data.tasks.find((t) => t.id === taskId);
    if (task) task.done = true;
    return saveData(data);
  },

  // Ask the AI to build today's schedule (NFR-01: should finish within 30 seconds).
  // TODO backend: POST `${CONFIG.DASHBOARD_URL}/api/schedules/generate`
  async generateDay() {
    await wait(1200); // pretend the AI is working
    return loadData();
  },

  async logout() {
    const data = await loadData();
    data.loggedIn = false;
    return saveData(data);
  },

  // Demo only: logging back in restores the fake user so you can keep testing.
  // Real version: open the dashboard login page and let it set the session.
  async demoLogin() {
    const data = await loadData();
    data.loggedIn = true;
    return saveData(data);
  },

  async addCalendar(icalUrl) {
    // TODO backend: POST `${CONFIG.DASHBOARD_URL}/api/calendar/import` with { url: icalUrl }
    const data = await loadData();
    data.calendars.push("Imported calendar " + (data.calendars.length - 1));
    data.icalUrls = [...(data.icalUrls || []), icalUrl];
    return saveData(data);
  },

  async removeCalendar(index) {
    const data = await loadData();
    data.calendars.splice(index, 1);
    return saveData(data);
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
