// JS folder for calendar.html to support the imported events for calenar view

const calendarDays = document.getElementById("calendar-days");
const calendarStatus = document.getElementById("calendar-status");
const calendarPeriod = document.getElementById("calendar-period");
const calendarFilter = document.getElementById("calendar-filter");
const calendarFilterToggle = document.getElementById("calendar-filter-toggle");
const calendarFilterOptions = document.getElementById("calendar-filter-options");
const previousButton = document.getElementById("calendar-previous");
const nextButton = document.getElementById("calendar-next");
const viewButtons = document.querySelectorAll("[data-calendar-view]");
const selectedEventEmpty = document.getElementById("selected-event-empty");
const selectedEventDetails = document.getElementById("selected-event-details");
const selectedEventName = document.getElementById("selected-event-name");
const selectedEventTime = document.getElementById("selected-event-time");
const selectedEventLocation = document.getElementById("selected-event-location");
const selectedEventCalendar = document.getElementById("selected-event-calendar");
const eventDone = document.getElementById("event-done");
const eventNotify = document.getElementById("event-notify");
const reminderNote = document.getElementById("reminder-note");
const eventSaveError = document.getElementById("event-save-error");
const calendarReminder = document.getElementById("calendar-reminder");
const savingEvents = new Set();

const trashEventButton = document.getElementById("trash-event");
const trashEventStatus = document.getElementById("trash-event-status");
const eventCompletion = document.getElementById("event-completion");
const eventCompletionStatus = document.getElementById("event-completion-status");
const eventCompletionNote = document.getElementById("event-completion-note");
const eventPriorityScore = document.getElementById("event-priority-score");
const saveEventPriorityButton = document.getElementById("save-event-priority");
const eventPriorityStatus = document.getElementById("event-priority-status");
const calendarLabelList = document.getElementById("calendar-label-list");
const calendarLabelStatus = document.getElementById("calendar-label-status");
const eventLabelPicker = document.getElementById("event-label-picker");
const eventLabelOptions = document.getElementById("event-label-options");
const eventLabelStatus = document.getElementById("event-label-status");
let calendarLabels = [];
let eventLabels = new Map();
const hiddenLabelIds = new Set();
const savingEventLabels = new Set();
const savingEventCompletion = new Set();
const savingEventPriority = new Set();

// stores the events and changes based on view init.
let calendarEvents = [];
let eventsLoaded = false;
let selectedEvent = null;
let currentView = "week";
let selectedDate = new Date();
selectedDate.setHours(0, 0, 0, 0);

function addDays(date, amount) {
    const result = new Date(date);
    result.setDate(result.getDate() + amount);
    return result;
}

function startOfWeek(date) {
    // return date of monday in terms of local time
    const result = new Date(date);
    const daysSinceMonday = (result.getDay() + 6) % 7;
    result.setDate(result.getDate() - daysSinceMonday);
    result.setHours(0, 0, 0, 0);
    return result;
}

function dateKey(date) {
    // return in year, month, day format.
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function eventDateKey(event) {
    if (event.all_day && event.imported) {
        return new Date(event.start).toISOString().slice(0, 10);
    }
    return dateKey(new Date(event.start));
}

function getVisibleDates() {
    if (currentView === "day") {
        return [new Date(selectedDate)];
    }

    if (currentView === "week") {
        const firstDay = startOfWeek(selectedDate);
        return Array.from({ length: 7 }, (_, index) => addDays(firstDay, index));
    }

    const firstOfMonth = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
    const lastOfMonth = new Date(selectedDate.getFullYear(), selectedDate.getMonth() + 1, 0);
    const firstDay = startOfWeek(firstOfMonth);
    const lastDay = addDays(startOfWeek(lastOfMonth), 6);
    const dates = [];
    for (let date = firstDay; date <= lastDay; date = addDays(date, 1)) {
        dates.push(date);
    }
    return dates;
}

function formatPeriod(dates) {
        const monthYear = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
    if (currentView === "day") {
        return new Intl.DateTimeFormat(undefined, {
            weekday: "long",
            month: "long",
            day: "numeric",
            year: "numeric",
        }).format(dates[0]);
    }
    if (currentView === "month") {
        return monthYear.format(selectedDate);
    }

    // week view
    const first = dates[0];
    const last = dates[dates.length - 1];
    if (first.getFullYear() === last.getFullYear() && first.getMonth() === last.getMonth()) {
        return `${new Intl.DateTimeFormat(undefined, { month: "short" }).format(first)} ${first.getDate()}–${last.getDate()}, ${last.getFullYear()}`;
    }
    return `${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(first)} – ${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(last)}`;
}

function formatEventTime(event) {
    if (event.all_day) {
        return "All day";
    }
    return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
        .format(new Date(event.start));
}

function eventStart(event) {
    return event.all_day && event.imported
        ? new Date(`${eventDateKey(event)}T00:00:00`)
        : new Date(event.start);
}

function formatSelectedEventTime(event) {
    const start = eventStart(event);
    const date = new Intl.DateTimeFormat(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
    }).format(start);
    if (event.all_day) {
        return `${date} · All day`;
    }

    const timeOptions = { hour: "numeric", minute: "2-digit" };
    const startTime = new Intl.DateTimeFormat(undefined, timeOptions).format(start);
    const end = new Date(event.end);
    const formattedEndDate = new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
    }).format(end);
    const endTime = new Intl.DateTimeFormat(undefined, timeOptions).format(end);
    return dateKey(start) === dateKey(end)
        ? `${date} · ${startTime}–${endTime}`
        : `${date} ${startTime} – ${formattedEndDate} ${endTime}`;
}

function renderSelectedEvent() {
    eventSaveError.hidden = true;
    const isSelected = selectedEvent !== null;
    selectedEventEmpty.hidden = isSelected;
    selectedEventDetails.hidden = !isSelected;
    if (!isSelected) {
        eventCompletionStatus.hidden = true;
        eventCompletionNote.hidden = true;
        eventPriorityStatus.hidden = true;
        return;
    }

    selectedEventName.textContent = selectedEvent.title || "(no title)";
    selectedEventTime.textContent = formatSelectedEventTime(selectedEvent);
    selectedEventCalendar.textContent = selectedEvent.calendar || "Imported calendar";
    selectedEventLocation.textContent = selectedEvent.location || "";
    selectedEventLocation.hidden = !selectedEvent.location;
    eventCompletion.checked = selectedEvent.completion_status === "completed";
    eventCompletion.disabled = savingEventCompletion.has(selectedEvent.event_id);
    eventCompletionNote.hidden = !selectedEvent.imported;
    eventPriorityScore.value = selectedEvent.priority_score ?? "";
    eventPriorityScore.disabled = savingEventPriority.has(selectedEvent.event_id);
    saveEventPriorityButton.disabled = savingEventPriority.has(selectedEvent.event_id);
    eventDone.checked = selectedEvent.completion_status === "done";
    eventNotify.value = selectedEvent.reminder_minutes ?? "";
    eventDone.disabled = eventNotify.disabled = savingEvents.has(selectedEvent);
    reminderNote.hidden = selectedEvent.reminder_minutes == null;
    reminderNote.textContent = eventDone.checked ? "Reminders pause while marked Done."
        : reminderTime(selectedEvent) <= Date.now() ? "This reminder time has passed."
        : "Keep this calendar open for reminders.";
    renderEventLabels(selectedEvent);
}

async function saveEventChange(change) {
    const event = selectedEvent;
    if (!event || savingEvents.has(event)) return;
    savingEvents.add(event);
    eventDone.disabled = eventNotify.disabled = true;
    eventSaveError.hidden = true;
    let failed = false;
    try {
        const response = await mytimeAuth.apiFetch(`/api/events/${encodeURIComponent(event.event_id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(change),
        });
        if (!response.ok) throw new Error();
        Object.assign(event, change);
    } catch {
        failed = true;
    } finally {
        savingEvents.delete(event);
        renderCalendar();
        if (failed && selectedEvent === event) {
            eventSaveError.textContent = "Could not save this change. Please try again.";
            eventSaveError.hidden = false;
        }
    }
}

eventDone.addEventListener("change", () =>
    saveEventChange({ completion_status: eventDone.checked ? "done" : "not done" }));
eventNotify.addEventListener("change", () => {
    const minutes = eventNotify.value === "off" ? null : Number(eventNotify.value);
    if (minutes != null && window.Notification?.permission === "default") {
        Notification.requestPermission().catch(() => {});
    }
    return saveEventChange({ reminder_minutes: minutes });
});

function reminderTime(event) {
    return eventStart(event).getTime() - event.reminder_minutes * 60000;
}

let lastReminderCheck = Date.now();
function checkReminders() {
    const now = Date.now();
    const due = calendarEvents.filter(event => {
        if (event.reminder_minutes == null || event.completion_status === "done") return false;
        const time = reminderTime(event);
        return lastReminderCheck < time && time <= now;
    });
    lastReminderCheck = now;
    if (!due.length) return;
    const message = due.map(event => `${event.title} · ${formatSelectedEventTime(event)}`).join(" / ");
    calendarReminder.textContent = `Reminder: ${message}`;
    calendarReminder.hidden = false;
    setTimeout(() => {
        if (calendarReminder.textContent === `Reminder: ${message}`) calendarReminder.hidden = true;
    }, 60000);
    if (window.Notification?.permission === "granted") {
        try {
            new Notification("MyTime reminder", { body: message });
        } catch {
            // Some mobile browsers only support notifications through a service worker.
        }
    }
}
setInterval(checkReminders, 15000);

function labelCheckbox(label, checked) {
    const row = document.createElement("label");
    row.className = "check";
    if (label.notes) row.title = label.notes;
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = label.label_id;
    checkbox.checked = checked;
    const swatch = document.createElement("span");
    swatch.className = "label-swatch";
    swatch.style.backgroundColor = label.color;
    swatch.setAttribute("aria-hidden", "true");
    row.append(checkbox, swatch, label.name);
    return row;
}

function renderEventLabels(event) {
    eventLabelPicker.hidden = calendarLabels.length === 0;
    eventLabelPicker.disabled = savingEventLabels.has(event.event_id);
    const unassigned = document.createElement("option");
    unassigned.value = "";
    unassigned.textContent = "No label";
    const options = calendarLabels.map((label) => {
        const option = document.createElement("option");
        option.value = label.label_id;
        option.textContent = label.name;
        return option;
    });
    eventLabelOptions.replaceChildren(unassigned, ...options);
    eventLabelOptions.value = eventLabels.get(event.event_id) ?? "";
}

eventLabelOptions.addEventListener("change", async () => {
    const event = selectedEvent;
    if (!event || savingEventLabels.has(event.event_id)) return;
    const labelId = eventLabelOptions.value;
    savingEventLabels.add(event.event_id);
    eventLabelPicker.disabled = true;
    eventLabelStatus.hidden = true;
    try {
        const response = await mytimeAuth.apiFetch(`/api/events/${event.event_id}/labels`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ label_ids: labelId ? [labelId] : [] }),
        });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(data.detail || "Could not save the event label.");
        }
        eventLabels.set(event.event_id, labelId);
    } catch (error) {
        if (selectedEvent === event) {
            eventLabelStatus.textContent = error.message;
            eventLabelStatus.hidden = false;
        }
    } finally {
        savingEventLabels.delete(event.event_id);
        renderCalendar();
    }
});

saveEventPriorityButton.addEventListener("click", async () => {
    const event = selectedEvent;
    if (!event || savingEventPriority.has(event.event_id)) {
        return;
    }

    const value = eventPriorityScore.value.trim();
    const priorityScore = value === "" ? null : Number(value);
    if (priorityScore !== null && (!Number.isInteger(priorityScore) || priorityScore < 0)) {
        eventPriorityStatus.textContent = "Enter a whole number of 0 or greater.";
        eventPriorityStatus.hidden = false;
        return;
    }

    savingEventPriority.add(event.event_id);
    eventPriorityScore.disabled = true;
    saveEventPriorityButton.disabled = true;
    eventPriorityStatus.hidden = true;
    try {
        const response = await mytimeAuth.apiFetch(
            `/api/events/${encodeURIComponent(event.event_id)}/priority`,
            {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ priority_score: priorityScore }),
            },
        );
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.detail || "Could not save the priority score.");
        }
        event.priority_score = data.priority_score;
        if (selectedEvent === event) {
            eventPriorityStatus.textContent = "Priority score saved.";
            eventPriorityStatus.hidden = false;
        }
    } catch (error) {
        if (selectedEvent === event) {
            eventPriorityStatus.textContent = error.message;
            eventPriorityStatus.hidden = false;
        }
    } finally {
        savingEventPriority.delete(event.event_id);
        renderCalendar();
    }
});

eventCompletion.addEventListener("change", async () => {
    const event = selectedEvent;
    if (!event || savingEventCompletion.has(event.event_id)) {
        return;
    }

    const previousStatus = event.completion_status;
    const completionStatus = eventCompletion.checked ? "completed" : "pending";
    savingEventCompletion.add(event.event_id);
    eventCompletion.disabled = true;
    eventCompletionStatus.hidden = true;
    try {
        const response = await mytimeAuth.apiFetch(
            `/api/events/${encodeURIComponent(event.event_id)}/completion`,
            {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ completion_status: completionStatus }),
            },
        );
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.detail || "Could not update event completion.");
        }
        event.completion_status = data.completion_status;
        eventCompletionStatus.textContent = "Completion status saved.";
        eventCompletionStatus.hidden = false;
    } catch (error) {
        event.completion_status = previousStatus;
        if (selectedEvent === event) {
            eventCompletionStatus.textContent = error.message;
            eventCompletionStatus.hidden = false;
        }
    } finally {
        savingEventCompletion.delete(event.event_id);
        renderCalendar();
    }
});

async function loadCalendarLabels() {
    try {
        const response = await mytimeAuth.apiFetch("/api/calendar-labels");
        if (!response.ok) throw new Error("Could not load labels.");
        const { labels, assignments } = await response.json();
        calendarLabels = labels;
        eventLabels = new Map(Object.entries(assignments).map(([eventId, labelIds]) => [eventId, labelIds[0]]));
        for (const label of labels) {
            const row = document.createElement("div");
            row.className = "label-item";
            const control = labelCheckbox(label, true);
            control.addEventListener("change", (event) => {
                if (event.target.checked) hiddenLabelIds.delete(label.label_id);
                else hiddenLabelIds.add(label.label_id);
                renderCalendar();
            });
            row.append(control);
            calendarLabelList.append(row);
        }
        calendarLabelStatus.hidden = labels.length > 0;
        calendarLabelStatus.textContent = "Create labels in Settings.";
        renderCalendar();
    } catch (error) {
        calendarLabelStatus.textContent = error.message;
    }
}

function makeEventElement(event) {
    const item = document.createElement("article");
    item.className = selectedEvent === event ? "calendar-event selected" : "calendar-event";
    const label = calendarLabels.find(({label_id}) => label_id === eventLabels.get(event.event_id));
    if (label) item.style.setProperty("--event-label-color", label.color);
    item.tabIndex = 0;
    item.setAttribute("role", "button");
    item.setAttribute("aria-pressed", String(selectedEvent === event));
    item.addEventListener("click", () => {
        eventLabelStatus.hidden = true;
        eventCompletionStatus.hidden = true;
        eventPriorityStatus.hidden = true;
        selectedEvent = event;
        renderCalendar();
    });
    item.addEventListener("keydown", (keyboardEvent) => {
        if (keyboardEvent.key === "Enter" || keyboardEvent.key === " ") {
            keyboardEvent.preventDefault();
            eventLabelStatus.hidden = true;
            eventCompletionStatus.hidden = true;
            eventPriorityStatus.hidden = true;
            selectedEvent = event;
            renderCalendar();
        }
    });

    const time = document.createElement("span");
    time.className = "calendar-event-time";
    time.textContent = formatEventTime(event);
    item.appendChild(time);

    const title = document.createElement("strong");
    title.textContent = event.title || "(no title)";
    item.appendChild(title);

    if (event.location) {
        const location = document.createElement("span");
        location.textContent = event.location;
        item.appendChild(location);
    }

    const source = document.createElement("span");
    source.className = "calendar-event-source";
    source.textContent = event.calendar;
    item.appendChild(source);

    return item;
}
function populateCalendarFilter(calendars) {
    const options = calendars.map((calendar) => {
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.value = calendar.source_id;
        checkbox.checked = true;
        const name = document.createElement("span");
        name.textContent = calendar.name;
        label.append(checkbox, name);
        return label;
    });
    calendarFilterOptions.replaceChildren(...(options.length ? options : ["No calendars"]));
}

function renderWeeklyProgress(eventsByDate) {
    if (!eventsLoaded) return;
    const monday = startOfWeek(selectedEvent ? eventStart(selectedEvent) : selectedDate);
    const dates = Array.from({ length: 7 }, (_, offset) => addDays(monday, offset));
    const tasks = dates.flatMap(date => eventsByDate.get(dateKey(date)) || []);
    const done = tasks.filter(event => event.completion_status === "done").length;
    const percent = tasks.length ? Math.round(done * 100 / tasks.length) : 0;
    document.getElementById("weekly-count").textContent =
        `${done} of ${tasks.length} ${tasks.length === 1 ? "task" : "tasks"} done`;
    document.getElementById("weekly-period").textContent =
        dateKey(monday) === dateKey(startOfWeek(new Date())) ? "This week"
        : `Week of ${monday.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
    const meter = document.getElementById("weekly-progress");
    meter.max = tasks.length || 1;
    meter.value = done;
    meter.textContent = document.getElementById("weekly-percent").textContent = `${percent}%`;
}

function renderCalendar() {
    const dates = getVisibleDates();
    const eventsByDate = new Map();
    const selectedSourceIds = new Set(Array.from(
        calendarFilterOptions.querySelectorAll("input:checked"), (checkbox) => checkbox.value,
    ));
    const visibleEvents = calendarEvents.filter((event) =>
        selectedSourceIds.has(event.source_id)
        && !hiddenLabelIds.has(eventLabels.get(event.event_id)),
    );
    const visibleDateKeys = new Set(dates.map(dateKey));
    if (selectedEvent && (
        !visibleEvents.includes(selectedEvent)
        || !visibleDateKeys.has(eventDateKey(selectedEvent))
    )) {
        selectedEvent = null;
    }
    for (const event of visibleEvents) {
        const key = eventDateKey(event);
        if (!eventsByDate.has(key)) {
            eventsByDate.set(key, []);
        }
        eventsByDate.get(key).push(event);
    }
    renderWeeklyProgress(eventsByDate);
    calendarPeriod.textContent = formatPeriod(dates);
    const grid = document.createElement("div");
    grid.className = `week ${currentView}-view`;

    if (currentView === "month") {
        const weekdays = document.createElement("div");
        weekdays.className = "month-weekdays";
        for (let offset = 0; offset < 7; offset += 1) {
            const weekday = document.createElement("span");
            weekday.textContent = new Intl.DateTimeFormat(undefined, { weekday: "short" })
                .format(addDays(startOfWeek(selectedDate), offset));
            weekdays.appendChild(weekday);
        }
        calendarDays.replaceChildren(weekdays, grid);
    } else {
        calendarDays.replaceChildren(grid);
    }

    let visibleEventCount = 0;
    for (const date of dates) {
        const day = document.createElement("section");
        day.className = "calendar-day";
        if (currentView === "month" && date.getMonth() !== selectedDate.getMonth()) {
            day.classList.add("other-month");
        }

        const heading = document.createElement("h2");
        const label = document.createElement("span");
        label.textContent = currentView === "month"
            ? String(date.getDate())
            : new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(date);
        const number = document.createElement("b");
        number.textContent = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
        if (currentView === "month") {
            heading.append(label);
        } else {
            heading.append(label, number);
        }
        day.appendChild(heading);

        const eventList = document.createElement("div");
        eventList.className = "calendar-day-events";
        const events = eventsByDate.get(dateKey(date)) || [];
        for (const event of events) {
            eventList.appendChild(makeEventElement(event));
            visibleEventCount += 1;
        }
        day.appendChild(eventList);
        grid.appendChild(day);
    }

    calendarStatus.textContent = visibleEventCount
        ? `Showing ${visibleEventCount} event${visibleEventCount === 1 ? "" : "s"}.`
        : "No events in this period.";
    renderSelectedEvent();
}

function changePeriod(direction) {
    if (currentView === "day") {
        selectedDate = addDays(selectedDate, direction);
    } else if (currentView === "week") {
        selectedDate = addDays(selectedDate, direction * 7);
    } else {
        selectedDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth() + direction, 1);
    }
    renderCalendar();
}

// event listener for the calender
viewButtons.forEach((button) => {
    button.addEventListener("click", () => {
        currentView = button.dataset.calendarView;
        viewButtons.forEach((viewButton) => {
            const isSelected = viewButton === button;
            viewButton.setAttribute("aria-pressed", String(isSelected));
            viewButton.classList.toggle("chosen", isSelected);
        });
        previousButton.setAttribute("aria-label", `Previous ${currentView}`);
        nextButton.setAttribute("aria-label", `Next ${currentView}`);
        renderCalendar();
    });
});

previousButton.addEventListener("click", () => changePeriod(-1));
nextButton.addEventListener("click", () => changePeriod(1));
calendarFilterOptions.addEventListener("change", renderCalendar);
calendarFilter.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && calendarFilter.open) {
        calendarFilter.open = false;
        calendarFilterToggle.focus();
    }
});
document.addEventListener("click", (event) => {
    if (calendarFilter.open && !calendarFilter.contains(event.target)) {
        calendarFilter.open = false;
    }
});

trashEventButton.addEventListener("click", async () => {
    const event = selectedEvent;
    if (!event) {
        return;
    }

    trashEventButton.disabled = true;
    trashEventStatus.hidden = true;
    try {
        const response = await mytimeAuth.apiFetch(`/api/events/${encodeURIComponent(event.event_id)}/trash`, {
            method: "POST",
        });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(data.detail || "Could not move the event to trash.");
        }
        calendarEvents = calendarEvents.filter((entry) => entry.event_id !== event.event_id);
        renderCalendar();
        trashEventStatus.textContent = `Moved “${event.title}” to the Trash bin.`;
    } catch (error) {
        trashEventStatus.textContent = error.message;
    } finally {
        trashEventButton.disabled = false;
        trashEventStatus.hidden = false;
    }
});

async function loadCalendarEvents() {
    try {
        const [eventsResponse, calendarsResponse] = await Promise.all([
            mytimeAuth.apiFetch("/api/events?include_personal=true"),
            mytimeAuth.apiFetch("/api/calendars?include_personal=true"),
        ]);
        const [events, calendars] = await Promise.all([
            eventsResponse.json(),
            calendarsResponse.json(),
        ]);
        if (!eventsResponse.ok) {
            throw new Error(events.detail || "The server could not load calendar events.");
        }
        if (!calendarsResponse.ok) {
            throw new Error(calendars.detail || "The server could not load calendars.");
        }
        if (!Array.isArray(events) || !Array.isArray(calendars)) {
            throw new Error("The server returned an invalid calendar response.");
        }
        calendarEvents = events;
        populateCalendarFilter(calendars);
        eventsLoaded = true;
        renderCalendar();
    } catch (error) {
        document.getElementById("weekly-period").textContent = "Could not load tasks";
        calendarFilterOptions.textContent = "Could not load calendars";
        calendarStatus.textContent = error instanceof Error
            ? `Could not load events: ${error.message}`
            : "Could not load events from the server.";
    }
}

renderCalendar();
loadCalendarEvents();
loadCalendarLabels();
