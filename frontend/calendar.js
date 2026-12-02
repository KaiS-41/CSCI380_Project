// JS folder for calendar.html to support the imported events for calenar view

const calendarDays = document.getElementById("calendar-days");
const calendarStatus = document.getElementById("calendar-status");
const calendarPeriod = document.getElementById("calendar-period");
const calendarFilter = document.getElementById("calendar-filter");
const previousButton = document.getElementById("calendar-previous");
const nextButton = document.getElementById("calendar-next");
const viewButtons = document.querySelectorAll("[data-calendar-view]");
const selectedEventEmpty = document.getElementById("selected-event-empty");
const selectedEventDetails = document.getElementById("selected-event-details");
const selectedEventName = document.getElementById("selected-event-name");
const selectedEventTime = document.getElementById("selected-event-time");
const selectedEventLocation = document.getElementById("selected-event-location");
const selectedEventCalendar = document.getElementById("selected-event-calendar");

const trashEventButton = document.getElementById("trash-event");
const trashEventStatus = document.getElementById("trash-event-status");
const calendarLabelList = document.getElementById("calendar-label-list");
const calendarLabelStatus = document.getElementById("calendar-label-status");
const eventLabelPicker = document.getElementById("event-label-picker");
const eventLabelOptions = document.getElementById("event-label-options");
const eventLabelStatus = document.getElementById("event-label-status");
let calendarLabels = [];
let eventLabelIds = new Map();
const hiddenLabelIds = new Set();
const savingEventLabels = new Set();

// stores the events and changes based on view init.
let calendarEvents = [];
let selectedEvent = null;
const allCalendarsValue = "__all_calendars__";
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

function formatSelectedEventTime(event) {
    const start = event.all_day && event.imported
        ? new Date(`${eventDateKey(event)}T00:00:00`)
        : new Date(event.start);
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
    const isSelected = selectedEvent !== null;
    selectedEventEmpty.hidden = isSelected;
    selectedEventDetails.hidden = !isSelected;
    if (!isSelected) {
        return;
    }

    selectedEventName.textContent = selectedEvent.title || "(no title)";
    selectedEventTime.textContent = formatSelectedEventTime(selectedEvent);
    selectedEventCalendar.textContent = selectedEvent.calendar || "Imported calendar";
    selectedEventLocation.textContent = selectedEvent.location || "";
    selectedEventLocation.hidden = !selectedEvent.location;
    renderEventLabels(selectedEvent);
}

function labelCheckbox(label, checked) {
    const row = document.createElement("label");
    row.className = "check";
    if (label.notes) row.title = label.notes;
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = label.label_id;
    checkbox.checked = checked;
    row.append(checkbox, label.name);
    return row;
}

function renderEventLabels(event) {
    eventLabelPicker.hidden = calendarLabels.length === 0;
    eventLabelPicker.disabled = savingEventLabels.has(event.event_id);
    const assigned = eventLabelIds.get(event.event_id) ?? [];
    eventLabelOptions.replaceChildren(...calendarLabels.map((label) =>
        labelCheckbox(label, assigned.includes(label.label_id)),
    ));
}

eventLabelOptions.addEventListener("change", async () => {
    const event = selectedEvent;
    if (!event || savingEventLabels.has(event.event_id)) return;
    const labelIds = Array.from(eventLabelOptions.querySelectorAll("input:checked"), (input) => input.value);
    savingEventLabels.add(event.event_id);
    eventLabelPicker.disabled = true;
    eventLabelStatus.hidden = true;
    try {
        const response = await mytimeAuth.apiFetch(`/api/events/${event.event_id}/labels`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ label_ids: labelIds }),
        });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(data.detail || "Could not save event labels.");
        }
        eventLabelIds.set(event.event_id, labelIds);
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

async function loadCalendarLabels() {
    try {
        const response = await mytimeAuth.apiFetch("/api/calendar-labels");
        if (!response.ok) throw new Error("Could not load labels.");
        const { labels, assignments } = await response.json();
        calendarLabels = labels;
        eventLabelIds = new Map(Object.entries(assignments));
        for (const label of labels) {
            if (label.is_hidden) hiddenLabelIds.add(label.label_id);
            const row = document.createElement("div");
            row.className = "label-item";
            const control = labelCheckbox(label, !label.is_hidden);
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
    item.tabIndex = 0;
    item.setAttribute("role", "button");
    item.setAttribute("aria-pressed", String(selectedEvent === event));
    item.addEventListener("click", () => {
        eventLabelStatus.hidden = true;
        selectedEvent = event;
        renderCalendar();
    });
    item.addEventListener("keydown", (keyboardEvent) => {
        if (keyboardEvent.key === "Enter" || keyboardEvent.key === " ") {
            keyboardEvent.preventDefault();
            eventLabelStatus.hidden = true;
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
// need way to view each indiivudal scheudle.
// eventually will make so if ai generates, it will just edit the following or ask to make
// a new schedule
function populateCalendarFilter(calendars) {
    const sortedCalendars = Array.from(calendars).sort(
        (first, second) => Date.parse(second.imported_at) - Date.parse(first.imported_at),
    );
    const options = [];
    for (const calendar of sortedCalendars) {
        const option = document.createElement("option");
        option.value = calendar.source_id;
        const importedAt = new Date(calendar.imported_at);
        const formattedImportTime = new Intl.DateTimeFormat(undefined, {
            dateStyle: "medium",
            timeStyle: "medium",
        }).format(importedAt);
        option.textContent = calendar.imported ? `${calendar.name} — ${formattedImportTime}` : calendar.name;
        options.push(option);
    }

    if (sortedCalendars.length > 1) {
        const allOption = document.createElement("option");
        allOption.value = allCalendarsValue;
        allOption.textContent = "All calendars";
        options.push(allOption);
    } else if (options.length === 0) {
        const emptyOption = document.createElement("option");
        emptyOption.value = "";
        emptyOption.textContent = "No calendars";
        calendarFilter.replaceChildren(emptyOption);
        calendarFilter.disabled = true;
        return;
    }
    calendarFilter.innerHTML = '';
    options.forEach(option => calendarFilter.appendChild(option));
    calendarFilter.value = sortedCalendars[0].source_id;
    calendarFilter.disabled = false;
}

function renderCalendar() {
    const dates = getVisibleDates();
    const eventsByDate = new Map();
    const selectedSourceId = calendarFilter.value;
    const visibleEvents = calendarEvents.filter((event) =>
        (selectedSourceId === allCalendarsValue || event.source_id === selectedSourceId)
        && !(eventLabelIds.get(event.event_id) ?? []).some((id) => hiddenLabelIds.has(id)),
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
            viewButton.classList.toggle("chosen", isSelected);
        });
        previousButton.setAttribute("aria-label", `Previous ${currentView}`);
        nextButton.setAttribute("aria-label", `Next ${currentView}`);
        renderCalendar();
    });
});

previousButton.addEventListener("click", () => changePeriod(-1));
nextButton.addEventListener("click", () => changePeriod(1));
calendarFilter.addEventListener("change", renderCalendar);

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

async function loadImportedEvents() {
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
        renderCalendar();
    } catch (error) {
        const errorOption = document.createElement("option");
        errorOption.value = "";
        errorOption.textContent = "Could not load calendars";
        calendarFilter.replaceChildren(errorOption);
        calendarFilter.disabled = true;
        calendarStatus.textContent = error instanceof Error
            ? `Could not load events: ${error.message}`
            : "Could not load events from the server.";
    }
}

renderCalendar();
loadImportedEvents();
loadCalendarLabels();
