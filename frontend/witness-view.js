const ownerName = document.getElementById("owner-name");
const taskStatus = document.getElementById("witness-task-status");
const tasksDone = document.getElementById("tasks-done");
const completionRate = document.getElementById("completion-rate");
const taskRows = document.getElementById("witness-task-rows");
const eventDay = document.getElementById("event-day");

function localDateValue(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

eventDay.value = localDateValue(new Date());

async function requestWitnessView(path, options) {
    const response = await mytimeAuth.apiFetch(path, options);
    const data = await response.json().catch(() => null);
    if (!response.ok || data === null) {
        throw new Error(data?.detail || "Could not load task progress.");
    }
    return data;
}

function makeTaskRow(task, index, ownerId) {
    const row = document.createElement("tr");

    const taskId = document.createElement("th");
    taskId.scope = "row";
    taskId.textContent = String("Event " + (index + 1));

    const priority = document.createElement("td");
    priority.textContent = task.priority_score === null
        ? "Not set"
        : String(task.priority_score);

    const statusCell = document.createElement("td");
    const badge = document.createElement("span");
    const statuses = {
        pending: { label: "Not done", badge: "pending" },
        in_progress: { label: "In progress", badge: "moved" },
        completed: { label: "Done", badge: "accepted" },
        untracked: { label: "Not tracked", badge: "neutral" },
    };
    const status = statuses[task.completion_status || "untracked"] || {
        label: "Unknown",
        badge: "neutral",
    };
    badge.className = `badge ${status.badge}`;
    badge.textContent = status.label;
    statusCell.append(badge);

    const actionCell = document.createElement("td");
    const nudgeButton = document.createElement("button");
    nudgeButton.type = "button";
    nudgeButton.className = "button tint small";
    nudgeButton.textContent = "Nudge";
    nudgeButton.addEventListener("click", async () => {
        nudgeButton.disabled = true;
        try {
            await requestWitnessView(
                `/api/witnesses/${encodeURIComponent(ownerId)}/tasks/${encodeURIComponent(task.event_id)}/nudge`,
                { method: "POST" },
            );
            alert(`Succesffully Nudged :) `);
        } catch (error) {
            alert(`Could not nudge: ${error.message}`);
        } finally {
            nudgeButton.disabled = false;
        }
    });
    actionCell.append(nudgeButton);

    row.append(taskId, priority, statusCell, actionCell);
    return row;
}

async function loadWitnessTaskProgress() {
    const ownerId = new URLSearchParams(window.location.search).get("owner_id");
    if (!ownerId) {
        throw new Error("Select an accepted witness invitation to view task progress.");
    }

    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!timeZone) {
        throw new Error("Could not determine your time zone for the day filter.");
    }
    const query = new URLSearchParams({
        event_day: eventDay.value,
        time_zone: timeZone,
    });

    eventDay.disabled = true;
    taskStatus.classList.remove("error");
    taskStatus.textContent = `Loading events for ${eventDay.value}...`;
    const [invitations, tasks] = await Promise.all([
        requestWitnessView("/api/witness-invitations"),
        requestWitnessView(
            `/api/witnesses/${encodeURIComponent(ownerId)}/tasks?${query}`,
        ),
    ]);
    const invitation = invitations.find(
        (item) => item.owner_id === ownerId && item.status === "accepted",
    );
    if (invitation) {
        ownerName.textContent = `${invitation.name}'s task progress`;
    }

    const trackedTasks = tasks.filter((task) => task.completion_status !== null);
    const completedCount = trackedTasks.filter(
        (task) => task.completion_status === "completed",
    ).length;
    const completionPercentage = trackedTasks.length
        ? Math.round((completedCount / trackedTasks.length) * 100)
        : 0;
    tasksDone.textContent = `${completedCount} / ${trackedTasks.length}`;
    completionRate.textContent = `${completionPercentage}%`;
    taskRows.replaceChildren(...tasks.map((task, index) => makeTaskRow(task, index, ownerId)));
    taskStatus.textContent = tasks.length
        ? `Events loaded for ${eventDay.value}.`
        : `No events on ${eventDay.value}.`;
    eventDay.disabled = false;
}

function showLoadError(error) {
    eventDay.disabled = false;
    taskStatus.textContent = error.message;
    taskStatus.classList.add("error");
}

eventDay.addEventListener("change", () => {
    loadWitnessTaskProgress().catch(showLoadError);
});

loadWitnessTaskProgress().catch(showLoadError);
