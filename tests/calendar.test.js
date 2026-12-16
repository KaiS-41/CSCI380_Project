const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

function calendar(loadResponse) {
    const elements = new Map();
    function element(id) {
        if (!elements.has(id)) elements.set(id, {
            addEventListener(type, handler) { this[type] = handler; },
            setAttribute() {}, append() {}, appendChild() {}, replaceChildren() {},
            querySelectorAll: () => [{ value: "personal" }, { value: "import" }],
        });
        return elements.get(id);
    }
    const saves = [];
    const context = vm.createContext({
        document: {
            getElementById: element, createElement: () => element(Symbol()),
            addEventListener() {}, querySelectorAll: () => [],
        },
        window: {}, setInterval() {}, setTimeout() {},
        mytimeAuth: {
            apiFetch(path, options) {
                if (!options) return loadResponse ?? new Promise(() => {});
                const body = JSON.parse(options.body);
                saves.push([path, body]);
                if (path.endsWith("/completion")) {
                    return {
                        ok: !context.fail,
                        json: async () => context.fail
                            ? { detail: "Could not update event completion." }
                            : body,
                    };
                }
                return { ok: !context.fail };
            },
        },
    });
    const run = code => vm.runInContext(code, context);
    run(fs.readFileSync(require.resolve("../frontend/calendar.js"), "utf8"));
    if (loadResponse) return { element };
    run(`
        eventsLoaded = true;
        selectedDate = new Date(2026, 11, 28);
        calendarEvents = [
            { event_id: "a", source_id: "personal", start: "2026-12-28T09:00", end: "2026-12-28T10:00", completion_status: "not done" },
            { event_id: "b", source_id: "import", start: "2027-01-03T00:00Z", imported: true, all_day: true, completion_status: "done" },
            { event_id: "c", source_id: "personal", start: "2027-01-04T00:00", completion_status: "not done" },
        ];
        selectedEvent = calendarEvents[0];
        renderCalendar();
    `);
    return { element, run, saves, context };
}

test("plain-text server errors show a calendar error", async () => {
    const failed = calendar(new Response("Internal Server Error", { status: 500 }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(failed.element("calendar-status").textContent,
        "Could not load events: The server could not load calendar events.");
});

test("weekly progress distinguishes a failed load from an empty week", async () => {
    const failed = calendar({ ok: false, json: async () => ({}) });
    const empty = calendar({ ok: true, json: async () => [] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(failed.element("weekly-period").textContent, "Could not load tasks");
    assert.equal(empty.element("weekly-count").textContent, "0 of 0 tasks done");
    assert.equal(empty.element("weekly-percent").textContent, "0%");
});

test("Done toggles persist and count only Monday through Sunday across years", async () => {
    const { element, run, saves } = calendar();
    const done = element("event-done");
    assert.equal(element("weekly-count").textContent, "1 of 2 tasks done");
    done.checked = true;
    await done.change();
    assert.equal(element("weekly-percent").textContent, "100%");
    done.checked = false;
    await done.change();
    assert.deepEqual(saves, [
        ["/api/events/a", { completion_status: "done" }],
        ["/api/events/a", { completion_status: "not done" }],
    ]);
    assert.equal(element("weekly-progress").value, 1);
    run("changePeriod(1)");
    assert.equal(element("weekly-count").textContent, "0 of 1 task done");
    run("changePeriod(1)");
    assert.equal(element("weekly-count").textContent, "0 of 0 tasks done");
    assert.equal(element("weekly-percent").textContent, "0%");
});

test("failed saves restore the checkbox and progress", async () => {
    const { element, context } = calendar();
    context.fail = true;
    element("event-done").checked = true;
    await element("event-done").change();
    assert.equal(element("event-done").checked, false);
    assert.equal(element("event-save-error").hidden, false);
    assert.equal(element("weekly-percent").textContent, "50%");
});

test("reminders fire once at the selected offset and can be disabled", async () => {
    const { element, run, saves } = calendar();
    const notify = element("event-notify");
    notify.value = "30";
    await notify.change();
    run(`
        selectedEvent.title = "Meeting";
        Date.now = () => new Date("2026-12-28T08:30").getTime();
        lastReminderCheck = Date.now() - 1000;
        checkReminders();
    `);
    const alert = element("calendar-reminder");
    assert.match(alert.textContent, /Meeting/);
    alert.hidden = true;
    run("checkReminders()");
    assert.equal(alert.hidden, true);
    notify.value = "off";
    await notify.change();
    assert.equal(notify.value, "off");
    notify.value = "";
    await notify.change();
    assert.equal(notify.value, "");
    assert.deepEqual(saves, [
        ["/api/events/a", { reminder_minutes: 30, reminder_disabled: false }],
        ["/api/events/a", { reminder_minutes: null, reminder_disabled: true }],
        ["/api/events/a", { reminder_minutes: null, reminder_disabled: false }],
    ]);
});
