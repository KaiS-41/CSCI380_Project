const importForm = document.getElementById("ical-import-form");
const importInput = document.getElementById("ical-url");
const importButton = document.getElementById("ical-import");
const importStatus = document.getElementById("ical-import-status");
const calendarList = document.getElementById("imported-calendar-list");
const calendarListStatus = document.getElementById("calendar-list-status");
const refreshCalendarsButton = document.getElementById("refresh-calendars");

function setImportStatus(message, isError = false) {
    importStatus.textContent = message;
    importStatus.classList.toggle("error", isError);
}

async function requestJson(path, options = {}) {
    const response = await mytimeAuth.apiFetch(path, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(data.detail || `The server returned ${response.status}.`);
    }
    return data;
}

function normalizeCalendarUrl(value) {
    const trimmed = value.trim();
    const normalized = trimmed.replace(/^webcal:\/\//i, "https://");
    let url;
    try {
        url = new URL(normalized);
    } catch {
        throw new Error("Enter a valid calendar URL.");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("Calendar links must use http://, https://, or webcal://.");
    }
    return normalized;
}

function renderCalendars(calendars) {
    calendarList.replaceChildren();
    if (calendars.length === 0) {
        const empty = document.createElement("li");
        empty.className = "empty";
        empty.textContent = "No calendars imported yet.";
        calendarList.append(empty);
        return;
    }

    for (const calendar of calendars) {
        const item = document.createElement("li");
        const name = document.createElement("strong");
        name.textContent = calendar.name;
        const importedAt = document.createElement("span");
        importedAt.className = "muted";
        importedAt.textContent = `Imported ${new Date(calendar.imported_at).toLocaleString()}`;
        item.append(name, importedAt);
        calendarList.append(item);
    }
}

async function loadCalendars() {
    refreshCalendarsButton.disabled = true;
    calendarListStatus.textContent = "Loading calendars...";
    try {
        const calendars = await requestJson("/api/calendars");
        if (!Array.isArray(calendars)) {
            throw new Error("The server returned an invalid calendar list.");
        }
        renderCalendars(calendars);
        calendarListStatus.textContent = "";
    } catch (error) {
        calendarList.replaceChildren();
        calendarListStatus.textContent = error instanceof Error
            ? `Could not load calendars: ${error.message}`
            : "Could not load calendars.";
    } finally {
        refreshCalendarsButton.disabled = false;
    }
}

importForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    let url;
    try {
        url = normalizeCalendarUrl(importInput.value);
    } catch (error) {
        setImportStatus(error instanceof Error ? error.message : "Enter a valid calendar URL.", true);
        return;
    }

    importButton.disabled = true;
    importButton.textContent = "Importing...";
    setImportStatus("");
    try {
        const result = await requestJson("/api/import", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url }),
        });
        importInput.value = "";
        setImportStatus(`Imported ${result.imported} events from "${result.calendar}".`);
        await loadCalendars();
    } catch (error) {
        setImportStatus(
            error instanceof Error ? error.message : "Could not import that calendar.",
            true,
        );
    } finally {
        importButton.disabled = false;
        importButton.textContent = "Import";
    }
});

refreshCalendarsButton.addEventListener("click", loadCalendars);
loadCalendars();
