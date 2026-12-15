(() => {
    const storageKey = "mytime.theme";
    const root = document.documentElement;

    function applyTheme(value) {
        const theme = value === "dark" ? "dark" : "light";
        root.dataset.theme = theme;
        for (const button of document.querySelectorAll("[data-theme-choice]")) {
            const selected = button.dataset.themeChoice === theme;
            button.classList.toggle("tint", selected);
            button.setAttribute("aria-pressed", String(selected));
        }
    }

    function restoreTheme() {
        try {
            applyTheme(localStorage.getItem(storageKey));
        } catch {
            // Keep the current theme if browser storage is unavailable.
        }
    }

    restoreTheme();
    window.addEventListener("storage", (event) => {
        if (event.key === storageKey || event.key === null) restoreTheme();
    });
    window.addEventListener("pageshow", (event) => {
        if (event.persisted) restoreTheme();
    });

    document.addEventListener("DOMContentLoaded", () => applyTheme(root.dataset.theme));
    document.addEventListener("click", (event) => {
        const button = event.target.closest("[data-theme-choice]");
        if (!button) return;
        applyTheme(button.dataset.themeChoice);
        try {
            localStorage.setItem(storageKey, root.dataset.theme);
        } catch {
            // The chosen theme still applies on this page.
        }
    });
})();
