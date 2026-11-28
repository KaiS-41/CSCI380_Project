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

document.getElementById("importForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("icalUrl");
  await api.addCalendar(input.value.trim());
  input.value = "";
  toast.textContent = "Calendar imported";
  toast.hidden = false;
  setTimeout(() => (toast.hidden = true), 2500);
  draw();
});

draw();
