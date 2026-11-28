// popup.js - draws the popup and handles button clicks.
// Every time you click the extension icon, Chrome loads popup.html fresh and this file runs again.

const $ = (id) => document.getElementById(id);
let state = null;

// ---------- helpers
function minutesOf(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function nowMinutes() {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

// Pick the task for the "current task" card.
// status is "now" (happening), "overdue" (not done and its end time has passed),
// "next" (upcoming), or "over" (every task is done or past, so the day is over).
function pickCurrentTask(tasks) {
  const now = nowMinutes();
  const open = tasks.filter((t) => !t.done);
  const happening = open.find((t) => minutesOf(t.start) <= now && now < minutesOf(t.end));
  if (happening) return { task: happening, status: "now" };
  const upcoming = open.find((t) => minutesOf(t.start) > now);
  if (!upcoming) return { task: null, status: "over" };
  const overdue = open.find((t) => minutesOf(t.end) <= now);
  if (overdue) return { task: overdue, status: "overdue" };
  return { task: upcoming, status: "next" };
}

const STATUS_LABELS = { now: "Now", overdue: "Overdue", next: "Next" };

function syncText(lastSynced) {
  if (!lastSynced) return "Not synced yet";
  const secs = Math.max(0, Math.round((Date.now() - lastSynced) / 1000));
  if (secs < 5) return "Synced just now";
  if (secs < 60) return `Synced ${secs} sec ago`;
  return `Synced ${Math.round(secs / 60)} min ago`;
}

function showToast(text) {
  const toast = $("toast");
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => (toast.hidden = true), 2500);
}

// ---------- drawing
function render() {
  const loggedIn = state.loggedIn;
  $("appView").hidden = !loggedIn;
  $("loggedOutView").hidden = loggedIn;
  $("logoutBtn").hidden = !loggedIn;
  $("userLabel").textContent = loggedIn ? `Logged in as ${state.user.name}` : "";
  $("syncStatus").textContent = loggedIn ? syncText(state.lastSynced) : "";
  if (!loggedIn) return;

  // Current task card
  const { task, status } = pickCurrentTask(state.tasks);
  if (task) {
    $("nowLabel").textContent = `${STATUS_LABELS[status]}, ${task.start} - ${task.end}`;
    $("nowTitle").textContent = task.title;
    $("nowPriority").textContent = task.fixed ? "From your calendar" : `${task.priority} priority`;
    $("markDoneBtn").hidden = false;
    $("markDoneBtn").dataset.taskId = task.id;
  } else {
    $("nowLabel").textContent = "Today";
    $("nowTitle").textContent = "Day's over";
    $("nowPriority").textContent = "";
    $("markDoneBtn").hidden = true;
  }

  // Up next: the next 3 unfinished tasks after the current one
  const list = $("upNext");
  list.replaceChildren();
  const next = state.tasks.filter((t) => !t.done && (!task || t.id !== task.id)).slice(0, 3);
  if (next.length === 0) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "Nothing else today";
    list.append(li);
  }
  for (const t of next) {
    const li = document.createElement("li");
    const time = document.createElement("span");
    time.className = "time";
    time.textContent = t.start;
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = t.title;
    li.append(time, name);
    if (t.fixed) {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = "fixed";
      li.append(tag);
    }
    list.append(li);
  }

  // Progress
  const done = state.tasks.filter((t) => t.done).length;
  const total = state.tasks.length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  $("progText").textContent = `${done} of ${total} done`;
  $("progFill").style.width = pct + "%";
  $("progBar").setAttribute("aria-valuenow", String(pct));

  // Calendars
  $("calList").textContent = "Calendars: " + (state.calendars.join(", ") || "none");
}

// ---------- actions
async function refresh() {
  const btn = $("refreshBtn");
  btn.classList.add("spinning");
  btn.disabled = true;
  $("syncStatus").textContent = "Syncing...";
  state = await api.refreshCalendar();
  btn.classList.remove("spinning");
  btn.disabled = false;
  render();
}

$("refreshBtn").addEventListener("click", refresh);

$("markDoneBtn").addEventListener("click", async (e) => {
  const id = Number(e.currentTarget.dataset.taskId);
  state = await api.markDone(id);
  render();
  showToast("Marked as done");
});

$("generateBtn").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = "Generating...";
  state = await api.generateDay();
  btn.disabled = false;
  btn.textContent = "Generate my day";
  render();
  showToast("Your day is ready");
});

$("chatBtn").addEventListener("click", () => api.openDashboard("/chat"));
$("dashBtn").addEventListener("click", () => api.openDashboard("/"));
$("importBtn").addEventListener("click", () => api.openOptions());

$("logoutBtn").addEventListener("click", async () => {
  state = await api.logout();
  render();
});

$("loginBtn").addEventListener("click", async () => {
  // Real app: api.openDashboard("/login"). For now this restores the demo user.
  state = await api.demoLogin();
  render();
  refresh();
});

// ---------- start
(async function init() {
  state = await api.getSchedule();
  render();
  if (state.loggedIn) refresh(); // NFR-04: refresh calendar data when the popup opens
  // Keep "Synced X sec ago" up to date while the popup is open,
  // and redraw when the minute changes so Now/Overdue/Day's over stay correct.
  let lastMinute = nowMinutes();
  setInterval(() => {
    if (!state || !state.loggedIn || $("refreshBtn").disabled) return;
    if (nowMinutes() !== lastMinute) {
      lastMinute = nowMinutes();
      render();
    } else {
      $("syncStatus").textContent = syncText(state.lastSynced);
    }
  }, 1000);
})();
