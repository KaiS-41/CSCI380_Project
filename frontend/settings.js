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

const labelList = document.getElementById("label-list");
const goalList = document.getElementById("goal-list");
const labelListStatus = document.getElementById("label-list-status");
const addLabelButton = document.getElementById("add-label");
const addGoalButton = document.getElementById("add-goal");
const saveButton = document.getElementById("save-settings-button");
const saveStatus = document.getElementById("save-settings-status");
const emailEnabled = document.getElementById("notification-email");
const reminderMinutes = document.getElementById("notification-minutes");
let savedNotifications;
const schedulingStart = document.getElementById("scheduling-start");
const schedulingEnd = document.getElementById("scheduling-end");
const schedulingTimeZone = document.getElementById("scheduling-time-zone");
const weekdays = [1, 2, 3, 4, 5, 6, 7];
let timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
let savedStart = "";
let savedEnd = "";
const savedGoals = new Map();
const savedLabels = new Map();
const removedGoals = new Set();
const removedLabels = new Set();

const defaultLabelColor = "#5145BD";

function newRowId() {
    // Browsers omit randomUUID on non-local HTTP development servers.
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    return Array.from(bytes, (byte, index) =>
        ([4, 6, 8, 10].includes(index) ? "-" : "") + byte.toString(16).padStart(2, "0"),
    ).join("");
}

function appendLabel(label = {}) {
    const row = document.getElementById("label-row").content.firstElementChild.cloneNode(true);
    row.dataset.id = label.label_id ?? newRowId();
    row.elements.namedItem("name").value = label.name ?? "";
    row.elements.namedItem("color").value = label.color ?? defaultLabelColor;
    row.addEventListener("submit", (event) => {
        event.preventDefault();
    });
    row.querySelector("button").addEventListener("click", () => {
        if (savedLabels.has(row.dataset.id)) removedLabels.add(row.dataset.id);
        row.remove();
        labelListStatus.hidden = labelList.children.length > 0;
        labelListStatus.textContent = "No labels yet.";
    });
    labelList.append(row);
    labelListStatus.hidden = true;
}

function appendGoal(goal = {}) {
    const row = document.getElementById("goal-row").content.firstElementChild.cloneNode(true);
    row.dataset.id = goal.goal_id ?? newRowId();
    const [title, hours] = row.querySelectorAll("input");
    title.value = goal.title ?? "";
    hours.value = goal.hours ?? "";
    row.querySelector("select").value = goal.priority ?? "";
    row.querySelector("button").addEventListener("click", () => {
        if (savedGoals.has(row.dataset.id)) removedGoals.add(row.dataset.id);
        row.remove();
    });
    goalList.append(row);
}

function readGoal(row) {
    const [title, hours] = row.querySelectorAll("input");
    const priority = row.querySelector("select").value || null;
    if (!title.value.trim() && !hours.value && !priority && !savedGoals.has(row.dataset.id)) {
        return null;
    }
    if (!title.value.trim() || !hours.checkValidity()) {
        throw new Error("Enter a goal name and use a nonnegative number for hours.");
    }
    return {
        goal_id: row.dataset.id,
        title: title.value.trim(),
        hours: hours.value === "" ? null : hours.valueAsNumber,
        priority,
    };
}

function readLabel(row) {
    const name = row.elements.namedItem("name").value.trim();
    const saved = savedLabels.get(row.dataset.id);
    if (!name && !saved) return null;
    if (!name) throw new Error("Enter a name for each label you want to keep.");
    const hex = row.elements.namedItem("color").value.trim().replace(/^#/, "");
    if (hex && !/^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) {
        throw new Error(`Enter a valid hex color for "${name}", such as #5145BD.`);
    }
    return {
        label_id: row.dataset.id,
        name,
        notes: saved?.notes ?? null,
        color: hex ? `#${hex.toUpperCase()}` : defaultLabelColor,
    };
}

function changedRows(list, readRow, savedRows, idField) {
    return Array.from(list.children, readRow).filter((row) =>
        row && JSON.stringify(row) !== JSON.stringify(savedRows.get(row[idField])),
    );
}

function renderScheduling({time_zone, windows}) {
    timeZone = time_zone ?? timeZone;
    const first = windows[0];
    const daily = windows.length === weekdays.length && weekdays.every((weekday, index) =>
        windows[index].weekday === weekday && windows[index].start_local === first.start_local
            && windows[index].end_local === first.end_local,
    );
    schedulingStart.value = daily ? first.start_local : "";
    schedulingEnd.value = daily ? first.end_local : "";
    if (!schedulingStart.value || !schedulingEnd.value) {
        schedulingStart.value = schedulingEnd.value = "";
    }
    savedStart = schedulingStart.value;
    savedEnd = schedulingEnd.value;
    schedulingTimeZone.textContent = windows.length && !savedStart
        ? `Custom hours are saved in ${timeZone}. Enter both times to replace them with a daily range.`
        : `Daily hours in ${timeZone}. Leave both blank for no time restriction.`;
}

function changedScheduling() {
    const start_local = schedulingStart.value;
    const end_local = schedulingEnd.value;
    if (schedulingStart.validity.badInput || schedulingEnd.validity.badInput) {
        throw new Error("Enter valid start and end times.");
    }
    if (start_local === savedStart && end_local === savedEnd) return undefined;
    if (!start_local && !end_local) {
        return { time_zone: timeZone, windows: [] };
    }
    if (!start_local || !end_local || !schedulingStart.checkValidity() || !schedulingEnd.checkValidity()) {
        throw new Error("Enter both a start and end time.");
    }
    if (schedulingEnd.valueAsNumber <= schedulingStart.valueAsNumber) {
        throw new Error("End time must be after start time on the same day.");
    }
    return { time_zone: timeZone, windows: weekdays.map((weekday) => ({ weekday, start_local, end_local })) };
}

addLabelButton.addEventListener("click", () => appendLabel());
addGoalButton.addEventListener("click", () => appendGoal());

saveButton.addEventListener("click", async () => {
    const controls = [saveButton, addLabelButton, addGoalButton, schedulingStart, schedulingEnd,
        emailEnabled, reminderMinutes,
        ...goalList.querySelectorAll("input, select, button"),
        ...labelList.querySelectorAll("input, button")];
    try {
        const goals = changedRows(goalList, readGoal, savedGoals, "goal_id");
        const labels = changedRows(labelList, readLabel, savedLabels, "label_id");
        const scheduling = changedScheduling();
        const notifications = {
            email_enabled: emailEnabled.checked,
            default_reminder_minutes: Number(reminderMinutes.value),
        };
        const notificationsChanged = notifications.email_enabled !== savedNotifications.email_enabled
            || notifications.default_reminder_minutes !== savedNotifications.default_reminder_minutes;
        controls.forEach((control) => { control.disabled = true; });
        saveStatus.textContent = "Saving...";
        await requestJson("/api/personalization", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                goals,
                labels,
                removed_goals: [...removedGoals],
                removed_labels: [...removedLabels],
                scheduling,
                notifications: notificationsChanged ? { ...notifications, time_zone: timeZone } : undefined,
            }),
        });
        removedGoals.forEach((id) => savedGoals.delete(id));
        removedLabels.forEach((id) => savedLabels.delete(id));
        removedGoals.clear();
        removedLabels.clear();
        goals.forEach((goal) => savedGoals.set(goal.goal_id, goal));
        labels.forEach((label) => savedLabels.set(label.label_id, label));
        for (const row of labelList.children) {
            const label = savedLabels.get(row.dataset.id);
            if (label) row.elements.namedItem("color").value = label.color;
        }
        if (scheduling) renderScheduling(scheduling);
        savedNotifications = notifications;
        saveStatus.textContent = "Saved.";
    } catch (error) {
        saveStatus.textContent = error.message;
    } finally {
        controls.forEach((control) => { control.disabled = false; });
    }
});

async function loadSettings() {
    const loadError = document.getElementById("settings-load-error");
    const timeout = setTimeout(() => {
        loadError.querySelector("p").textContent = "Settings are taking longer than expected.";
        loadError.hidden = false;
    }, 15000);
    try {
        const { goals, labels, scheduling, notifications } = await requestJson("/api/personalization", {
            cache: "no-store",
        });
        if (!notifications) {
            throw new Error("The server did not return notification settings. Restart the updated backend.");
        }
        savedNotifications = notifications;
        emailEnabled.checked = notifications.email_enabled;
        reminderMinutes.value = String(notifications.default_reminder_minutes);
        renderScheduling(scheduling);
        for (const { goal_id, title, hours, priority } of goals) {
            const goal = { goal_id, title, hours, priority };
            savedGoals.set(goal_id, goal);
            appendGoal(goal);
        }
        if (!goals.length) {
            appendGoal();
            appendGoal();
        }
        for (const { label_id, name, notes, color } of labels) {
            const label = { label_id, name, notes, color };
            savedLabels.set(label_id, label);
            appendLabel(label);
        }
        if (!labels.length) labelListStatus.textContent = "No labels yet.";
        addLabelButton.disabled = addGoalButton.disabled = saveButton.disabled = false;
        schedulingStart.disabled = schedulingEnd.disabled = false;
        emailEnabled.disabled = reminderMinutes.disabled = false;
        loadError.hidden = true;
    } catch (error) {
        loadError.querySelector("p").textContent = `Could not load settings. ${error.message}`;
        loadError.hidden = false;
        reminderMinutes.style.cursor = "not-allowed";
        labelListStatus.textContent = "Could not load goals and labels.";
        saveStatus.textContent = error.message;
    } finally {
        clearTimeout(timeout);
    }
}

loadSettings();
