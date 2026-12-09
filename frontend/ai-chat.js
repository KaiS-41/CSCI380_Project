"use strict";

const conversation = document.getElementById("conversation");
const greeting = conversation.firstElementChild;
const clearButton = document.getElementById("clear-chat");
const form = document.getElementById("chat-form");
const input = document.getElementById("chat-input");
const send = document.getElementById("chat-send");
const preview = document.getElementById("schedule-preview");
const statusText = document.getElementById("chat-status");
const applyButton = document.getElementById("apply-draft");
const undoButton = document.getElementById("undo-draft");
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const dateFormat = new Intl.DateTimeFormat(undefined, {
    weekday: "short", month: "short", day: "numeric", year: "numeric",
});
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const labels = { added: "Added", moved: "Moved", removed: "Removed", relabeled: "Label changed" };
let storageKey;
let messages = [];
let draft = { changes: [] };
let events = [];
let busy = false;

function appendMessage({ role, content }) {
    const message = document.createElement("div");
    message.className = role === "user" ? "message you" : "message assistant";
    const author = document.createElement("span");
    author.className = "message-author";
    author.textContent = role === "user" ? "You" : "MyTime AI";
    const body = document.createElement("p");
    body.textContent = content;
    message.append(author, body);
    conversation.append(message);
    conversation.scrollTop = conversation.scrollHeight;
}

function clearConversation() {
    messages = [];
    input.value = "";
    conversation.replaceChildren(greeting);
}

function recordCalendarAction(content) {
    const message = { role: "assistant", content };
    messages = [...messages, message].slice(-20);
    appendMessage(message);
}

function renderPreview() {
    preview.replaceChildren();
    if (events.length === 0) {
        const empty = document.createElement("p");
        empty.className = "subtle";
        empty.textContent = "Suggested events will appear here.";
        preview.append(empty);
        return;
    }

    let lastDay;
    for (const event of events) {
        const start = new Date(event.start);
        const day = dateFormat.format(start);
        if (day !== lastDay) {
            const heading = document.createElement("h3");
            heading.textContent = day;
            preview.append(heading);
            lastDay = day;
        }
        const item = document.createElement("div");
        item.className = "preview-item";
        const details = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = event.title;
        const time = document.createElement("small");
        const end = new Date(event.end);
        let when = event.all_day ? "All day" : timeFormat.formatRange(start, end);
        if (event.previous_start) {
            const previous = new Date(event.previous_start);
            when += ` (was ${dateFormat.format(previous)}${event.all_day ? "" : ` at ${timeFormat.format(previous)}`})`;
        }
        time.textContent = `${when} · ${event.calendar}`;
        details.append(title, time);
        if (event.label_name || (event.label_changed && event.status)) {
            const label = document.createElement("small");
            if (event.label_name) {
                label.className = "preview-event-label";
                label.style.borderInlineStartColor = event.label_color;
            }
            label.textContent = event.label_name ?? "No label";
            details.append(label);
        }
        item.append(details);
        if (event.status) {
            item.classList.add(event.status);
            const badge = document.createElement("span");
            badge.className = `badge ${event.status}`;
            badge.textContent = labels[event.status];
            item.append(badge);
        }
        preview.append(item);
    }
}

function refreshControls() {
    clearButton.disabled = send.disabled = busy || !storageKey;
    input.readOnly = busy;
    applyButton.disabled = undoButton.disabled = busy || draft.changes.length === 0;
}

function saveSession() {
    try {
        sessionStorage.setItem(storageKey, JSON.stringify({ messages, draft, events }));
    } catch {
        // The active page still holds the draft when browser storage is unavailable.
    }
}

async function request(path, body) {
    const response = await mytimeAuth.apiFetch(`/api/ai-calendar/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(typeof data.detail === "string" ? data.detail : "MyTime could not complete the request.");
    }
    return data;
}

form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const content = input.value.trim();
    if (!content || busy || !storageKey) return;

    const message = { role: "user", content };
    const nextMessages = [...messages, message].slice(-19);
    appendMessage(message);
    const pendingMessage = conversation.lastElementChild;
    input.value = "";
    busy = true;
    statusText.textContent = "MyTime is checking your schedule…";
    refreshControls();
    try {
        const data = await request("chat", { messages: nextMessages, draft, timezone: zone });
        const reply = { role: "assistant", content: data.reply };
        messages = [...nextMessages, reply];
        draft = data.draft;
        events = data.preview;
        appendMessage(reply);
        renderPreview();
        saveSession();
        statusText.textContent = "";
    } catch (error) {
        pendingMessage.remove();
        input.value = content;
        statusText.textContent = error.message;
    } finally {
        busy = false;
        refreshControls();
        input.focus();
    }
});

clearButton.addEventListener("click", () => {
    if (busy || !storageKey) return;
    clearConversation();
    saveSession();
    statusText.textContent = draft.changes.length
        ? "Chat cleared. Click Apply to save your draft or Undo to discard it."
        : "Chat cleared.";
    input.focus();
});

applyButton.addEventListener("click", async () => {
    if (busy || !draft.changes.length) return;
    busy = true;
    refreshControls();
    statusText.textContent = "Saving changes…";
    try {
        const { applied } = await request("apply", draft);
        events = events.filter((event) => event.status !== "removed").map((event) => ({
            ...event, status: null, previous_start: null,
        }));
        draft = { changes: [] };
        clearConversation();
        saveSession();
        renderPreview();
        statusText.textContent = `Saved ${applied} ${applied === 1 ? "change" : "changes"}.`;
    } catch (error) {
        statusText.textContent = error.message;
    } finally {
        busy = false;
        refreshControls();
    }
});

undoButton.addEventListener("click", () => {
    draft = { changes: [] };
    events = [];
    recordCalendarAction("You discarded the draft. Your calendar has not changed.");
    saveSession();
    renderPreview();
    refreshControls();
    statusText.textContent = "";
});

// The extension's "Generate my day" button opens this page with ?prompt=...
// Put that text in the message box so the user only has to press Send.
function fillPromptFromLink() {
    const params = new URLSearchParams(location.search);
    const prompt = params.get("prompt");
    if (!prompt) return;
    params.delete("prompt");
    const rest = params.toString();
    history.replaceState(null, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`);
    if (!input.value) input.value = prompt.slice(0, 4000);
    input.focus();
}

mytimeAuth.ready.then((session) => {
    if (!session) return;
    storageKey = `mytime-chat:${session.user.id}`;
    try {
        const saved = JSON.parse(sessionStorage.getItem(storageKey));
        if (saved) ({ messages, draft, events } = saved);
    } catch {
        // Start with an empty draft if browser storage is unavailable.
    }
    messages.forEach(appendMessage);
    renderPreview();
    refreshControls();
    fillPromptFromLink();
});
