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
const savedGoals = new Map();
const savedLabels = new Map();
const removedGoals = new Set();
const removedLabels = new Set();

function appendLabel(label = {}) {
    const row = document.getElementById("label-row").content.firstElementChild.cloneNode(true);
    row.dataset.id = label.label_id ?? crypto.randomUUID();
    row.elements.namedItem("name").value = label.name ?? "";
    row.elements.namedItem("show").checked = !label.is_hidden;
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
    row.dataset.id = goal.goal_id ?? crypto.randomUUID();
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
    return {
        label_id: row.dataset.id,
        name,
        notes: saved?.notes ?? null,
        is_hidden: !row.elements.namedItem("show").checked,
    };
}

function changedRows(list, readRow, savedRows, idField) {
    return Array.from(list.children, readRow).filter((row) =>
        row && JSON.stringify(row) !== JSON.stringify(savedRows.get(row[idField])),
    );
}

addLabelButton.addEventListener("click", () => appendLabel());
addGoalButton.addEventListener("click", () => appendGoal());

saveButton.addEventListener("click", async () => {
    const controls = [saveButton, addLabelButton, addGoalButton,
        ...goalList.querySelectorAll("input, select, button"),
        ...labelList.querySelectorAll("input, button")];
    try {
        const goals = changedRows(goalList, readGoal, savedGoals, "goal_id");
        const labels = changedRows(labelList, readLabel, savedLabels, "label_id");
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
            }),
        });
        removedGoals.forEach((id) => savedGoals.delete(id));
        removedLabels.forEach((id) => savedLabels.delete(id));
        removedGoals.clear();
        removedLabels.clear();
        goals.forEach((goal) => savedGoals.set(goal.goal_id, goal));
        labels.forEach((label) => savedLabels.set(label.label_id, label));
        saveStatus.textContent = "Saved.";
    } catch (error) {
        saveStatus.textContent = error.message;
    } finally {
        controls.forEach((control) => { control.disabled = false; });
    }
});

async function loadGoalsAndLabels() {
    try {
        const { goals, labels } = await requestJson("/api/personalization");
        for (const { goal_id, title, hours, priority } of goals) {
            const goal = { goal_id, title, hours, priority };
            savedGoals.set(goal_id, goal);
            appendGoal(goal);
        }
        if (!goals.length) {
            appendGoal();
            appendGoal();
        }
        for (const { label_id, name, notes, is_hidden } of labels) {
            const label = { label_id, name, notes, is_hidden };
            savedLabels.set(label_id, label);
            appendLabel(label);
        }
        if (!labels.length) labelListStatus.textContent = "No labels yet.";
        addLabelButton.disabled = addGoalButton.disabled = saveButton.disabled = false;
    } catch (error) {
        labelListStatus.textContent = "Could not load goals and labels.";
        saveStatus.textContent = error.message;
    }
}

loadGoalsAndLabels();
