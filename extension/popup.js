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

// Pick the task for the card: "Now", "Overdue", "Next", or none when the day is over.
function pickCurrentTask(tasks) {
  const now = nowMinutes();
  const open = tasks.filter((t) => !t.done);
  const happening = open.find((t) => minutesOf(t.start) <= now && now < minutesOf(t.end));
  if (happening) return { task: happening, label: "Now" };
  const upcoming = open.find((t) => minutesOf(t.start) > now);
  if (!upcoming) return { task: null, label: "" }; // every task is done or past
  const overdue = open.find((t) => minutesOf(t.end) <= now);
  if (overdue) return { task: overdue, label: "Overdue" };
  return { task: upcoming, label: "Next" };
}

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

// Shown when the backend can't be reached or returns an error.
function showError(message) {
  state = null; // stops the "Synced X sec ago" timer from covering the error
  if (/log in/i.test(message)) {
    state = { loggedIn: false, user: null, calendars: [], tasks: [], lastSynced: null };
    render();
    $("loginStatus").textContent = message;
    return;
  }
  $("syncStatus").textContent = "Offline";
  $("nowLabel").textContent = "Can't connect";
  $("nowTitle").textContent = message;
  $("nowPriority").textContent = "";
  $("markDoneBtn").hidden = true;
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
  const { task, label } = pickCurrentTask(state.tasks);
  if (task) {
    $("nowLabel").textContent = `${label}, ${task.start} - ${task.end}`;
    $("nowTitle").textContent = task.title;
    $("nowPriority").textContent = task.fixed ? "From your calendar" : `${task.priority} priority`;
    $("markDoneBtn").hidden = false;
    $("markDoneBtn").dataset.taskId = task.id;
  } else {
    $("nowLabel").textContent = "Today";
    $("nowTitle").textContent = state.tasks.length ? "Day's over" : "No events today";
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
  try {
    state = await api.refreshCalendar();
    render();
  } catch (err) {
    showError(err.message);
  } finally {
    btn.classList.remove("spinning");
    btn.disabled = false;
  }
}

$("refreshBtn").addEventListener("click", refresh);

$("markDoneBtn").addEventListener("click", async (e) => {
  const id = e.currentTarget.dataset.taskId; // ids are text now (calendar + start time + title)
  try {
    state = await api.markDone(id);
    render();
    showToast("Marked as done");
  } catch (err) {
    showError(err.message);
  }
});

$("generateBtn").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = "Generating...";
  try {
    state = await api.generateDay();
    render();
    showToast("Your day is ready");
  } catch (err) {
    showError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Generate my day";
  }
});

$("chatBtn").addEventListener("click", () => api.openDashboard("/ai-chat.html"));
$("dashBtn").addEventListener("click", () => api.openDashboard("/"));
$("importBtn").addEventListener("click", () => api.openOptions());

$("logoutBtn").addEventListener("click", async () => {
  try {
    state = await api.logout();
    render();
    $("loginStatus").textContent = state.logoutWarning;
  } catch (err) {
    showError(err.message);
  }
});

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("loginBtn");
  button.disabled = true;
  $("loginStatus").textContent = "";
  try {
    const result = await api.login($("loginEmail").value.trim(), $("loginPassword").value);
    $("loginPassword").value = "";
    if (result.mfaSetupRequired) {
      $("loginStatus").textContent = "Set up an authenticator app in the MyTime web app before using the extension.";
      api.openDashboard("/account.html");
      return;
    }
    if (result.mfaRequired) {
      const code = window.prompt("Enter the current 6-digit code from your authenticator app.");
      if (code === null) {
        $("loginStatus").textContent = "Authenticator verification was cancelled. Please log in again.";
        return;
      }
      state = await api.verifyMfa(code.trim());
    } else {
      state = result;
    }
    render();
  } catch (err) {
    $("loginStatus").textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

$("signupBtn").addEventListener("click", () => {
  api.openDashboard("/account.html#signup");
});

// ---------- start
(async function init() {
  try {
    state = await api.getSchedule(); // NFR-04: loads fresh calendar data every time the popup opens
    render();
  } catch (err) {
    showError(err.message);
  }
  // Keep "Synced X sec ago" up to date while the popup is open
  setInterval(() => {
    if (state && state.loggedIn && !$("refreshBtn").disabled) {
      $("syncStatus").textContent = syncText(state.lastSynced);
    }
  }, 1000);
})();