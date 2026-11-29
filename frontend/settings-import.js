// Import funcitonality for the settings.html
// others functionality uneeded for now

// simplified functionality compared to original version for returning data since will view
// via supabase for the info.

const urlInput = document.getElementById("ical-url");
const importButton = document.getElementById("ical-import");
const statusElement = document.getElementById("ical-import-status");

function setImportStatus(message, kind = "") {
    statusElement.textContent = message;
    statusElement.className = kind;
}

async function importCalendar() {
    const url = urlInput.value.trim();
    if (!url) {
        setImportStatus("Please paste a valid link first.", "error");
        return;
    }

    importButton.disabled = true;
    setImportStatus("Currently Importing...");

    try {
        const response = await fetch("/api/import", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url }),
        });
        const data = await response.json();

        if (!response.ok) {
            setImportStatus(data.detail || "Something went wrong.", "error");
            return;
        }

        setImportStatus(`Saved ${data.imported} events from "${data.calendar}".`, "ok");
    } catch {
        setImportStatus("Could not reach the server.", "error");
    } finally {
        importButton.disabled = false;
    }
}

importButton.addEventListener("click", importCalendar);
urlInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
        importCalendar();
    }
});
