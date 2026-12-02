const rows = document.getElementById("trash-events");
const statusMessage = document.getElementById("trash-status");
const selectAll = document.getElementById("select-all-trash");
const restoreSelected = document.getElementById("restore-selected");
const deleteSelected = document.getElementById("delete-selected");
const emptyTrash = document.getElementById("empty-trash");
let busy = false;

function selectedIds() {
    return Array.from(rows.querySelectorAll("input:checked"), (input) => input.value);
}

function updateControls() {
    const total = rows.children.length;
    const selected = selectedIds().length;
    selectAll.checked = total > 0 && selected === total;
    selectAll.indeterminate = selected > 0 && selected < total;
    selectAll.disabled = busy || total === 0;
    emptyTrash.disabled = busy || total === 0;
    restoreSelected.disabled = busy || selected === 0;
    deleteSelected.disabled = busy || selected === 0;
    rows.querySelectorAll("button, input").forEach((control) => {
        control.disabled = busy;
    });
}

async function requestTrash(path, options) {
    const response = await mytimeAuth.apiFetch(path, options);
    const data = await response.json().catch(() => null);
    if (!response.ok || data === null) {
        throw new Error(data?.detail || "The server could not complete the Trash bin request.");
    }
    return data;
}

function makeRow(event) {
    const row = document.createElement("tr");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = event.event_id;
    checkbox.setAttribute("aria-label", `Select ${event.title} from ${event.calendar}`);
    row.insertCell().append(checkbox);

    const title = document.createElement("th");
    title.scope = "row";
    title.textContent = event.title;
    const calendar = document.createElement("div");
    calendar.className = "muted";
    calendar.textContent = event.calendar;
    title.append(calendar);
    row.append(title);
    row.insertCell().textContent = new Date(event.trashed_at).toLocaleDateString();
    const days = Math.max(0, Math.ceil((Date.parse(event.expires_at) - Date.now()) / 86400000));
    row.insertCell().textContent = `${days} ${days === 1 ? "day" : "days"}`;

    const actions = document.createElement("div");
    actions.className = "row action-pair";
    for (const [label, action, style] of [
        ["Restore", "restore", "button small"],
        ["Delete", "delete", "button danger small"],
    ]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = style;
        button.textContent = label;
        button.addEventListener("click", () => changeSelection(action, [event.event_id]));
        actions.append(button);
    }
    row.insertCell().append(actions);
    return row;
}

async function loadTrash() {
    const events = await requestTrash("/api/trash");
    rows.replaceChildren(...events.map(makeRow));
    return events.length ? "" : "The Trash bin is empty.";
}

async function runAction(action) {
    if (busy) {
        return;
    }
    busy = true;
    updateControls();
    try {
        statusMessage.textContent = await action();
    } catch (error) {
        statusMessage.textContent = error.message;
    } finally {
        busy = false;
        updateControls();
    }
}

function changeSelection(action, ids) {
    if (action === "delete" && !window.confirm("Permanently delete the selected events?")) {
        return;
    }
    runAction(async () => {
        const result = await requestTrash(`/api/trash/${action}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ event_ids: ids }),
        });
        await loadTrash();
        const count = result.restored ?? result.deleted;
        const verb = action === "restore" ? "Restored" : "Permanently deleted";
        return count ? `${verb} ${count} ${count === 1 ? "event" : "events"}.`
            : "The selected events are no longer available in the Trash bin.";
    });
}

rows.addEventListener("change", updateControls);
selectAll.addEventListener("change", () => {
    rows.querySelectorAll("input").forEach((input) => {
        input.checked = selectAll.checked;
    });
    updateControls();
});
restoreSelected.addEventListener("click", () => changeSelection("restore", selectedIds()));
deleteSelected.addEventListener("click", () => changeSelection("delete", selectedIds()));
emptyTrash.addEventListener("click", () => {
    if (window.confirm("Permanently delete all events in the Trash bin?")) {
        runAction(async () => {
            await requestTrash("/api/trash", { method: "DELETE" });
            return loadTrash();
        });
    }
});

runAction(loadTrash);
