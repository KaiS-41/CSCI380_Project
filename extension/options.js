// options.js - the "Import calendar" page (opened from the popup's Import calendar link).

const listEl = document.getElementById("calendarList");
const toast = document.getElementById("toast");

async function draw() {
  const data = await api.getSchedule();
  listEl.replaceChildren();
  data.calendars.forEach((name, index) => {
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.className = "name";
    label.textContent = name;
    const remove = document.createElement("button");
    remove.className = "link";
    remove.type = "button";
    remove.textContent = "Remove";
    remove.addEventListener("click", async () => {
      await api.removeCalendar(index);
      draw();
    });
    li.append(label, remove);
    listEl.append(li);
  });
}

function showToast(text) {
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => (toast.hidden = true), 2500);
}

// A calendar link must start with http and either contain "ical" or end in .ics.
function looksLikeCalendarLink(url) {
  const lower = url.toLowerCase();
  return lower.startsWith("http") && (lower.includes("ical") || lower.endsWith(".ics"));
}

document.getElementById("importForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("icalUrl");
  const url = input.value.trim();
  if (!looksLikeCalendarLink(url)) {
    input.setAttribute("aria-invalid", "true");
    showToast("That doesn't look like a calendar link");
    input.focus();
    return;
  }
  input.removeAttribute("aria-invalid");
  await api.addCalendar(url);
  input.value = "";
  showToast("Calendar imported");
  draw();
});

draw();
