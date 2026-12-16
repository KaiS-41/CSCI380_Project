(() => {
    const app = document.getElementById("mfa-app");
    const email = document.getElementById("mfa-email");
    const methodStatus = document.getElementById("mfa-status");
    const toggle = document.getElementById("change-password");
    const panel = document.getElementById("password-panel");
    const form = document.getElementById("change-password-form");
    const submit = form.querySelector("button");
    const passwordStatus = document.getElementById("password-status");
    const current = document.getElementById("current-password");
    const password = document.getElementById("new-password");
    const confirm = document.getElementById("confirm-password");
    const code = document.getElementById("password-code");
    const codeLabel = document.getElementById("password-code-label");
    let factorId;
    let emailConfigured = false;

    function status(element, message, error = false) {
        element.hidden = !message;
        element.textContent = message;
        element.classList.toggle("error", error);
    }

    async function signedInClient() {
        const initial = await mytimeAuth.ready;
        const client = await mytimeAuth.getClient();
        const { data, error } = await client.auth.getSession();
        if (error) throw error;
        if (!initial || initial.user.id !== data.session?.user.id) {
            throw new Error("Your session changed. Reload Settings to continue.");
        }
        return client;
    }

    function renderMethod(method) {
        for (const button of [app, email]) {
            const selected = button === (method === "email" ? email : app);
            button.classList.toggle("tint", selected);
            button.setAttribute("aria-pressed", String(selected));
        }
        app.disabled = false;
        email.disabled = !emailConfigured;
    }

    async function loadMethod() {
        try {
            const response = await mytimeAuth.apiFetch("/api/mfa/status", { cache: "no-store" });
            const result = await response.json();
            if (!response.ok || typeof result.email_configured !== "boolean") {
                throw new Error(result.detail || "Could not load the sign-in methods. Check that the updated server is running.");
            }
            emailConfigured = result.email_configured;
            renderMethod(result.preferred_method);
            status(methodStatus, emailConfigured
                ? "Choose the first method shown at sign-in."
                : "Email requires a confirmed address and a configured email sender.");
        } catch (error) {
            status(methodStatus, error.message, true);
        }
    }

    async function saveMethod(method) {
        app.disabled = email.disabled = true;
        try {
            const client = await signedInClient();
            const { error } = await client.auth.updateUser({ data: { mytime_mfa_method: method } });
            if (error) throw error;
            renderMethod(method);
            status(methodStatus, method === "email"
                ? "Saved. Choose Send email code at your next password sign-in."
                : "Saved. At your next sign-in, use your authenticator app or scan the setup code.");
        } catch (error) {
            status(methodStatus, error.message, true);
        } finally {
            app.disabled = false;
            email.disabled = !emailConfigured;
        }
    }

    app.addEventListener("click", () => saveMethod("totp"));
    email.addEventListener("click", () => saveMethod("email"));
    loadMethod();

    function showPasswordForm(open) {
        form.reset();
        factorId = null;
        code.disabled = codeLabel.hidden = true;
        panel.hidden = !open;
        toggle.setAttribute("aria-expanded", String(open));
        toggle.textContent = open ? "Cancel" : "Change password";
        status(passwordStatus, "");
        if (open) current.focus();
    }

    toggle.addEventListener("click", () => showPasswordForm(panel.hidden));

    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (password.value !== confirm.value) {
            status(passwordStatus, "The new passwords do not match.", true);
            return;
        }
        toggle.disabled = submit.disabled = true;
        status(passwordStatus, "Updating password…");
        try {
            const client = await signedInClient();
            const attributes = { current_password: current.value, password: password.value };
            if (factorId) {
                const { error } = await client.auth.mfa.challengeAndVerify({ factorId, code: code.value.trim() });
                if (error) throw error;
                factorId = null;
                code.disabled = codeLabel.hidden = true;
                code.value = "";
            } else if (!code.disabled) {
                attributes.nonce = code.value.trim();
            }
            const { error } = await client.auth.updateUser(attributes);
            if (error?.code === "insufficient_aal" || error?.code === "reauthentication_needed") {
                if (error.code === "insufficient_aal") {
                    const factors = await client.auth.mfa.listFactors();
                    if (factors.error) throw factors.error;
                    factorId = factors.data.totp.find(factor => factor.status === "verified")?.id;
                    if (!factorId) throw error;
                } else {
                    const result = await client.auth.reauthenticate();
                    if (result.error) throw result.error;
                }
                codeLabel.querySelector("span").textContent = factorId ? "Authenticator app code" : "Email code";
                code.disabled = codeLabel.hidden = false;
                code.value = "";
                code.focus();
                status(passwordStatus, "Enter the verification code and select Update password again.");
                return;
            }
            if (error) throw error;
            showPasswordForm(false);
            status(passwordStatus, "Password updated.");
        } catch (error) {
            status(passwordStatus, error.message, true);
        } finally {
            toggle.disabled = submit.disabled = false;
        }
    });
})();
