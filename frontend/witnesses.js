const form = document.getElementById("witness-invite-form");
const emailInput = document.getElementById("witness-email");
const statusMessage = document.getElementById("witness-status");
const witnessList = document.getElementById("witness-list");
const witnessCount = document.getElementById("witness-count");
const submitButton = form.querySelector('button[type="submit"]');
const incomingInviter = document.getElementById("incoming-inviter");
const incomingMessage = document.getElementById("incoming-message");
const acceptButton = document.getElementById("accept-invitation");
const declineButton = document.getElementById("decline-invitation");
const acceptedWitnesses = document.getElementById("accepted-witnesses");

async function requestWitnesses(path, options) {
    const response = await mytimeAuth.apiFetch(path, options);
    const data = await response.json().catch(() => null);
    if (!response.ok || data === null) {
        throw new Error(data?.detail || "The server could not complete the witness request.");
    }
    return data;
}

function initials(name) {
    return name.trim().split(/\s+/).slice(0, 2)
        .map((part) => part[0]).join("").toUpperCase();
}

function makeWitnessRow(witness, index) {
    const row = document.createElement("li");
    const person = document.createElement("span");
    person.className = "person";

    const avatar = document.createElement("span");
    avatar.className = `avatar ${["mint", "peach", "lilac"][index % 3]}`;
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = initials(witness.name);

    const name = document.createElement("strong");
    name.textContent = witness.name;
    person.append(avatar, name);

    const status = document.createElement("span");
    const allowedStatuses = ["pending", "accepted", "declined", "revoked"];
    status.className = `badge ${allowedStatuses.includes(witness.status) ? witness.status : "neutral"}`;
    status.textContent = witness.status[0].toUpperCase() + witness.status.slice(1);

    const action = document.createElement("button");
    action.type = "button";
    action.className = "button small";
    action.textContent = witness.status === "pending" ? "Cancel invite" : "Remove";
    action.addEventListener("click", () => removeWitness(witness, action));

    row.append(person, status, action);
    return row;
}

async function loadWitnesses() {
    const witnesses = await requestWitnesses("/api/witnesses");
    witnessCount.textContent = `${witnesses.length}`;
    if (witnesses.length) {
        witnessList.replaceChildren(...witnesses.map(makeWitnessRow));
    } else {
        const empty = document.createElement("li");
        empty.textContent = "No witnesses yet.";
        witnessList.replaceChildren(empty);
    }
}

function renderIncomingInvitations(invitations) {
    const pending = invitations.filter((invitation) => invitation.status === "pending");
    const current = pending[0];
    acceptButton.disabled = !current;
    declineButton.disabled = !current;

    if (!current) {
        incomingInviter.textContent = "No pending invitations";
        incomingMessage.textContent = "Invitations from other users will appear here.";
        delete acceptButton.dataset.ownerId;
        delete declineButton.dataset.ownerId;
        return;
    }

    incomingInviter.textContent = `${current.name} invited you to be a witness`;
    incomingMessage.textContent = pending.length > 1
        ? `You have ${pending.length} pending invitations. Respond to them one at a time.`
        : "You can see task status, priority scores, and overall progress.";
    acceptButton.dataset.ownerId = current.owner_id;
    declineButton.dataset.ownerId = current.owner_id;
}

function renderAcceptedInvitations(invitations) {
    const accepted = invitations.filter((invitation) => invitation.status === "accepted");
    if (!accepted.length) {
        const empty = document.createElement("span");
        empty.className = "muted";
        empty.textContent = "No accepted invitations yet.";
        acceptedWitnesses.replaceChildren(empty);
        return;
    }

    acceptedWitnesses.replaceChildren(...accepted.map((invitation) => {
        const entry = document.createElement("div");
        entry.className = "witness-for-item";

        const person = document.createElement("span");
        person.className = "person";
        const avatar = document.createElement("span");
        avatar.className = "avatar mint";
        avatar.setAttribute("aria-hidden", "true");
        avatar.textContent = initials(invitation.name);

        const identity = document.createElement("span");
        const name = document.createElement("strong");
        name.textContent = invitation.name;
        const details = document.createElement("small");
        details.textContent = "Accepted";
        identity.append(name, details);
        person.append(avatar, identity);

        const viewLink = document.createElement("a");
        viewLink.href = mytimeAuth.pageUrl(`witness-view.html?owner_id=${encodeURIComponent(invitation.owner_id)}`);
        viewLink.className = "button tint";
        viewLink.textContent = "View progress";
        entry.append(person, viewLink);
        return entry;
    }));
}

async function loadInvitations() {
    const invitations = await requestWitnesses("/api/witness-invitations");
    renderIncomingInvitations(invitations);
    renderAcceptedInvitations(invitations);
}

async function loadPageData() {
    await Promise.all([loadWitnesses(), loadInvitations()]);
}

function setStatus(message, isError = false) {
    statusMessage.textContent = message;
    statusMessage.classList.toggle("error", isError);
}

async function removeWitness(witness, button) {
    button.disabled = true;
    setStatus(witness.status === "pending"
        ? "Cancelling invitation..."
        : "Removing witness...");
    try {
        await requestWitnesses(`/api/witnesses/${witness.witness_id}`, {
            method: "DELETE",
        });
        setStatus(witness.status === "pending"
            ? "Invitation cancelled."
            : "Witness removed.");
        await loadPageData();
    } catch (error) {
        setStatus(error.message, true);
        button.disabled = false;
    }
}

async function respondToInvitation(status) {
    const ownerId = acceptButton.dataset.ownerId;
    if (!ownerId || acceptButton.disabled) {
        return;
    }

    acceptButton.disabled = true;
    declineButton.disabled = true;
    setStatus("");
    try {
        await requestWitnesses(`/api/witness-invitations/${ownerId}/respond`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status }),
        });
        setStatus(`Invitation ${status}.`);
        await loadPageData();
    } catch (error) {
        setStatus(error.message, true);
        acceptButton.disabled = false;
        declineButton.disabled = false;
    }
}

acceptButton.addEventListener("click", () => respondToInvitation("accepted"));
declineButton.addEventListener("click", () => respondToInvitation("declined"));

form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submitButton.disabled) {
        return;
    }

    submitButton.disabled = true;
    emailInput.disabled = true;
    setStatus("");
    try {
        const result = await requestWitnesses("/api/witnesses", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: emailInput.value }),
        });
        if (result.invited) {
            setStatus("Invitation added. The recipient will see it on their Witnesses page and email.");
            form.reset();
        } else {
            setStatus("This account already has an invitation or witness relationship. No changes were made.");
        }
        await loadPageData();
    } catch (error) {
        setStatus(error.message, true);
    } finally {
        submitButton.disabled = false;
        emailInput.disabled = false;
    }
});

async function initializeWitnesses() {
    try {
        await loadPageData();
    } catch (error) {
        setStatus(error.message, true);
    }
}

initializeWitnesses();
