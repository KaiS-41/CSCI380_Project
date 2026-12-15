const loginViews = ["login", "2fa", "signup", "forgot", "reset"];
const authStatus = document.getElementById("auth-status");
const initialUrl = new URL(window.location.href);
const initialHashParams = new URLSearchParams(initialUrl.hash.slice(1));
const initialResetMode = initialUrl.searchParams.get("mode") === "reset";
const recoveryRequestedInitially = initialUrl.hash === "#reset"
    || initialHashParams.get("type") === "recovery"
    || initialUrl.searchParams.get("type") === "recovery"
    || initialResetMode;
let recoveryUserId = null;
let resetReady = false;
let activeFactorId = null;

function showAuthStatus(message, isError = false) {
    authStatus.textContent = message;
    authStatus.classList.toggle("error", isError);
    authStatus.hidden = !message;
}

function routeToView() {
    const requestedView = location.hash.slice(1).split(/[?&]/, 1)[0];
    const requested = loginViews.includes(requestedView)
        ? requestedView
        : "login";
    const view = requested === "reset" && !resetReady
        ? activeFactorId ? "2fa" : "forgot"
        : requested;
    loginViews.forEach((name) => {
        document.getElementById(name).hidden = name !== view;
    });
    document.getElementById(view).querySelector("h1").insertAdjacentElement("afterend", authStatus);
    window.scrollTo(0, 0);
}

function getNextPath() {
    // for login, either redirect to next or the schedule/homepage
    const next = new URLSearchParams(location.search).get("next");
    return next && next.startsWith("/") && !next.startsWith("//") ? next : "/index.html";
}

function redirectAfterSignIn() {
    location.replace(getNextPath());
}

async function getTotpFactors(client) {
    const { data, error } = await client.auth.mfa.listFactors();
    if (error) {
        throw error;
    }
    if (!Array.isArray(data.totp)) {
        throw new Error("Supabase returned an invalid authenticator factor list.");
    }
    return data.totp;
}

function showTotpSetup(factor) {
    const card = document.getElementById("2fa");
    const title = card.querySelector("h1");
    const fieldset = card.querySelector("fieldset");
    const codeLabel = card.querySelector('label[for="code"]');
    const codeInput = document.getElementById("code");
    const verifyButton = card.querySelector("button.primary");

    let setupDetails = document.getElementById("totp-setup-details");
    if (!setupDetails) {
        setupDetails = document.createElement("div");
        setupDetails.id = "totp-setup-details";
        const description = document.createElement("p");
        description.textContent = "Scan this QR code with an authenticator app, or enter the setup key manually.";
        const qr = document.createElement("img");
        qr.id = "totp-setup-qr";
        qr.alt = "Authenticator setup QR code";
        qr.style.cssText = "display:block;width:220px;height:220px;margin:20px auto";
        const keyLabel = document.createElement("p");
        keyLabel.textContent = "Setup key:";
        const secret = document.createElement("code");
        secret.id = "totp-setup-secret";
        secret.style.cssText = "display:block;overflow-wrap:anywhere;padding:12px;background:#f3f4f6";
        setupDetails.append(description, qr, keyLabel, secret);
        codeLabel.before(setupDetails);
    }
    if (typeof factor.totp?.qr_code !== "string" || typeof factor.totp.secret !== "string") {
        throw new Error("Supabase did not return authenticator setup details.");
    }
    const qrCode = factor.totp.qr_code;
    if (qrCode.startsWith("data:image/svg+xml")) {
        document.getElementById("totp-setup-qr").src = qrCode;
    } else if (qrCode.startsWith("<svg")) {
        document.getElementById("totp-setup-qr").src =
            `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrCode)}`;
    } else {
        throw new Error("Supabase returned an unsupported authenticator QR code.");
    }
    document.getElementById("totp-setup-secret").textContent = factor.totp.secret;

    title.textContent = "Set up an authenticator app";
    fieldset.hidden = true;
    setupDetails.hidden = false;
    codeLabel.textContent = "6-digit setup code";
    verifyButton.textContent = "Verify and enable";
    codeInput.disabled = false;
    verifyButton.disabled = false;
    codeInput.value = "";
    location.hash = "2fa";
    showAuthStatus("Two-factor authentication is required before accessing your MyTime data.");
}

function showTotpChallenge() {
    const card = document.getElementById("2fa");
    const labels = card.querySelectorAll("fieldset label");
    const authenticatorLabel = [...labels].find((label) => label.textContent.includes("Authenticator app"));
    if (!authenticatorLabel) {
        throw new Error("The authenticator option is missing from the login screen.");
    }
    labels.forEach((label) => {
        if (label !== authenticatorLabel) {
            label.hidden = true;
        }
    });
    authenticatorLabel.querySelector("input").checked = true;
    card.querySelector("fieldset").disabled = true;
    card.querySelector("fieldset").hidden = false;
    card.querySelector("h1").textContent = "Enter your code";
    card.querySelector('label[for="code"]').textContent = "6-digit code";
    card.querySelector("button.primary").textContent = "Verify";
    card.querySelector(".back").hidden = false;
    const setupDetails = document.getElementById("totp-setup-details");
    if (setupDetails) {
        setupDetails.hidden = true;
    }
    document.getElementById("code").disabled = false;
    card.querySelector("button.primary").disabled = false;
    document.getElementById("code").value = "";
    location.hash = "2fa";
    showAuthStatus(recoveryUserId
        ? "Enter the 6-digit code from your authenticator app to reset your password."
        : "Open your authenticator app and enter the current 6-digit code.");
}

function finishAuthentication() {
    if (recoveryUserId) {
        resetReady = true;
        location.hash = "reset";
        routeToView();
        showAuthStatus("");
    } else {
        redirectAfterSignIn();
    }
}

async function routeAuthenticatedSession(client, recoveryId = null) {
    recoveryUserId = recoveryId;
    resetReady = false;
    activeFactorId = null;
    const { data: assurance, error: assuranceError } =
        await client.auth.mfa.getAuthenticatorAssuranceLevel();
    if (assuranceError) {
        throw assuranceError;
    }
    if (assurance.currentLevel === "aal2" ||
        (recoveryId && assurance.currentLevel === "aal1" && assurance.nextLevel === "aal1")) {
        finishAuthentication();
        return;
    }

    const factors = await getTotpFactors(client);
    const verifiedFactor = factors.find((factor) => factor.status === "verified");
    if (verifiedFactor) {
        activeFactorId = verifiedFactor.id;
        showTotpChallenge();
        return;
    }

    if (recoveryId) {
        throw new Error("No supported authenticator is available for recovery. Contact support.");
    }

    for (const factor of factors.filter((item) => item.status === "unverified")) {
        const { error } = await client.auth.mfa.unenroll({ factorId: factor.id });
        if (error) {
            throw error;
        }
    }
    const { data: enrollment, error: enrollError } = await client.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "MyTime authenticator",
    });
    if (enrollError) {
        throw enrollError;
    }
    activeFactorId = enrollment.id;
    showTotpSetup(enrollment);
}

async function verifyTotpCode(code) {
    if (!/^\d{6}$/.test(code)) {
        throw new Error("Enter the 6-digit code shown in your authenticator app.");
    }
    if (!activeFactorId) {
        throw new Error("No authenticator is ready to verify. Please sign in again.");
    }
    const client = await getClient();
    const { data: challenge, error: challengeError } = await client.auth.mfa.challenge({
        factorId: activeFactorId,
    });
    if (challengeError) {
        throw challengeError;
    }
    const { error: verifyError } = await client.auth.mfa.verify({
        factorId: activeFactorId,
        challengeId: challenge.id,
        code,
    });
    if (verifyError) {
        throw verifyError;
    }
    const { data: assurance, error: assuranceError } =
        await client.auth.mfa.getAuthenticatorAssuranceLevel();
    if (assuranceError) {
        throw assuranceError;
    }
    if (assurance.currentLevel !== "aal2") {
        throw new Error("Supabase did not confirm the second authentication factor.");
    }
    finishAuthentication();
}

document.getElementById("2fa").querySelector("button.primary").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    showAuthStatus("");
    try {
        await verifyTotpCode(document.getElementById("code").value.trim());
    } catch (error) {
        showAuthStatus(error instanceof Error ? error.message : "Could not verify the authenticator code.", true);
    } finally {
        button.disabled = false;
    }
});

document.getElementById("code").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
        event.preventDefault();
        document.getElementById("2fa").querySelector("button.primary").click();
    }
});

async function submitForm(form, action) {
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    showAuthStatus("");
    try {
        await action();
    } catch (error) {
        showAuthStatus(error instanceof Error ? error.message : "Authentication failed.", true);
    } finally {
        button.disabled = false;
    }
}

async function getClient() {
    return window.mytimeAuth.getClient();
}

document.getElementById("login-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    submitForm(form, async () => {
        const client = await getClient();
        const { error } = await client.auth.signInWithPassword({
            email: document.getElementById("email").value.trim(),
            password: document.getElementById("pass").value,
        });
        if (error) {
            throw error;
        }
        await routeAuthenticatedSession(client);
    });
});

document.getElementById("signup-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    submitForm(form, async () => {
        const username = document.getElementById("signup-username").value.trim();
        const email = document.getElementById("su-email").value.trim();
        const password = document.getElementById("su-pass").value;
        const confirmation = document.getElementById("su-pass2").value;
        if (password !== confirmation) {
            throw new Error("The passwords do not match.");
        }

        const client = await getClient();
        const { data, error } = await client.auth.signUp({
            email,
            password,
            options: {
                data: { username },
                emailRedirectTo: `${location.origin}/account.html`,
            },
        });
        if (error) {
            throw error;
        }
        if (data.session) {
            await routeAuthenticatedSession(client);
        } else {
            showAuthStatus("Check your email to confirm your account, then log in.");
        }
    });
});

document.getElementById("forgot-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    submitForm(form, async () => {
        const client = await getClient();
        const { error } = await client.auth.resetPasswordForEmail(
            document.getElementById("forgot-email").value.trim(),
            { redirectTo: `${location.origin}/account.html?mode=reset` },
        );
        if (error) {
            throw error;
        }
        showAuthStatus("If an account exists for that email, a password reset link has been sent.");
    });
});

document.getElementById("reset-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    submitForm(form, async () => {
        const password = document.getElementById("reset-password").value;
        const confirmation = document.getElementById("reset-password-confirm").value;
        if (password !== confirmation) {
            throw new Error("The passwords do not match.");
        }
        const client = await getClient();
        const { data, error: sessionError } = await client.auth.getSession();
        if (sessionError || !resetReady || !recoveryUserId || data.session?.user.id !== recoveryUserId) {
            throw new Error("Your recovery session has changed. Request a new reset link.");
        }
        const { error } = await client.auth.updateUser({ password });
        if (error) {
            throw error;
        }
        recoveryUserId = null;
        resetReady = false;
        form.reset();
        history.replaceState(null, "", location.pathname);
        showAuthStatus("Password updated. You can now log in.");
        location.hash = "login";
    });
});

window.addEventListener("hashchange", routeToView);
routeToView();

getClient().then(async (client) => {
    let recoverySession;
    client.auth.onAuthStateChange((event, session) => {
        if (event === "PASSWORD_RECOVERY") {
            recoverySession = session;
        }
    });
    const { data, error } = await client.auth.getSession();
    if (error) {
        throw error;
    }
    if (recoveryRequestedInitially || recoverySession) {
        // The SDK may consume the implicit callback before the listener runs.
        // A reset URL alone must never select a previously signed-in account.
        const token = recoverySession?.access_token ?? initialHashParams.get("access_token");
        if (!token || token !== data.session?.access_token) {
            location.hash = "forgot";
            showAuthStatus("This reset link is invalid or expired. Request a new link.", true);
            return;
        }
        await routeAuthenticatedSession(client, data.session.user.id);
    } else if (data.session) {
        await routeAuthenticatedSession(client);
    }
}).catch((error) => {
    showAuthStatus(error instanceof Error ? error.message : "Could not connect to Supabase.", true);
});
