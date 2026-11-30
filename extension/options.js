// options.js - the "Import calendar" page (opened from the popup's Import calendar link).
// Sends the link to the backend (POST /api/import), which downloads it and saves the events.

const listEl = document.getElementById("calendarList");
const toast = document.getElementById("toast");
const importBtn = document.getElementById("importBtn");

function showMessage(text) {
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(showMessage.timer);
  showMessage.timer = setTimeout(() => (toast.hidden = true), 4000);
}

async function draw() {
  listEl.replaceChildren();
  try {
    const calendars = await api.listCalendars();
    if (calendars.length === 0) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "No calendars imported yet";
      listEl.append(li);
    }
    for (const cal of calendars) {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = cal.name;
      const when = document.createElement("span");
      when.className = "tag";
      when.textContent = "imported " + new Date(cal.imported_at).toLocaleDateString();
      li.append(name, when);
      listEl.append(li);
    }
  } catch (err) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = err.message;
    listEl.append(li);
  }
}

// A calendar link must start with http(s) or webcal and contain "ical" or end in .ics.
function looksLikeCalendarLink(url) {
  const lower = url.toLowerCase();
  const goodStart = lower.startsWith("http") || lower.startsWith("webcal://");
  return goodStart && (lower.includes("ical") || lower.endsWith(".ics"));
}

document.getElementById("importForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("icalUrl");
  const url = input.value.trim();
  if (!looksLikeCalendarLink(url)) {
    showMessage("That doesn't look like a calendar link");
    return;
  }

  importBtn.disabled = true;
  importBtn.textContent = "Importing...";
  try {
    const result = await api.importCalendar(url);
    input.value = "";
    showMessage(`Saved ${result.imported} events from "${result.calendar}".`);
    draw();
  } catch (err) {
    showMessage(err.message);
  } finally {
    importBtn.disabled = false;
    importBtn.textContent = "Import";
  }
});

draw();