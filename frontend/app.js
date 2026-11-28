const urlInput = document.getElementById("url");
const importBtn = document.getElementById("import");
const statusEl = document.getElementById("status");
const tbody = document.getElementById("events");
const emptyEl = document.getElementById("empty");

function setStatus(message, kind = "") {
      statusEl.textContent = message;
      statusEl.className = kind;
}

function formatWhen(ev) {
    const start = new Date(ev.start);
    if (ev.all_day) {
    // All-day events are stored as UTC midnight, so show the UTC date
    return start.toLocaleDateString(undefined, { 
        timeZone: "UTC", dateStyle: "medium" 
    }) + " (all day)";
    }
    return start.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

async function loadEvents() {
    const res = await fetch("/api/events");
    const events = await res.json();
    tbody.replaceChildren();
    emptyEl.hidden = events.length > 0;
  
    //   
    for (const ev of events) {
        const tr = document.createElement("tr");
        const imported = new Date(ev.imported_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
        for (const text of [formatWhen(ev), ev.title, ev.location || "", `${ev.calendar} (imported ${imported})`]) {
            const td = document.createElement("td");
            td.textContent = text;
            tr.appendChild(td);
        }
        tbody.appendChild(tr);
    }
}

async function importCalendar() {
    // WIP with no UI currently.
    const url = urlInput.value.trim();
    if (!url) return setStatus("Please paste a link first.", "error");
    importBtn.disabled = true;
    setStatus("Importing...");
    
    try {
        const res = await fetch("/api/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
        });

        const data = await res.json();
        if (!res.ok) {
            setStatus(data.detail || "Something went wrong.", "error");
        } else {
            setStatus(`Saved ${data.imported} events from "${data.calendar}".`, "ok");
            await loadEvents();
        }
    } catch {
        setStatus("Could not reach the server.", "error");
    } finally {
        importBtn.disabled = false;
    }
}

importBtn.addEventListener("click", importCalendar);
urlInput.addEventListener("keydown", (e) => { if (e.key === "Enter") importCalendar(); });
loadEvents();
