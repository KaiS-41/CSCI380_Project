const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const source = fs.readFileSync(require.resolve("../frontend/account.js"), "utf8");

async function openAccount({
    url = "?mode=reset#type=recovery&access_token=link",
    currentLevel = "aal1", nextLevel = "aal2",
    preferred = "totp",
    verified = false,
} = {}) {
    const location = new URL(url, "https://example.org/account.html");
    location.replace = path => location.href = new URL(path, location).href;
    const elements = new Map();
    function element(id) {
        if (!elements.has(id)) elements.set(id, {
            textContent: "Authenticator app",
            classList: { toggle() {} },
            querySelector: selector => element(id + selector),
            querySelectorAll: selector => [element(id + selector)],
            insertAdjacentElement() {},
            addEventListener(event, handler) { this[event] = handler; },
            reset() {},
        });
        return elements.get(id);
    }
    const session = { access_token: "link", user: { id: "alice" } };
    const updates = [];
    const auth = {
        onAuthStateChange() {},
        getSession: async () => ({ data: { session } }),
        updateUser: async input => { updates.push(input); return {}; },
        mfa: {
            getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel, nextLevel } }),
            listFactors: async () => ({ data: { totp: [{ id: "app", status: "verified" }] } }),
            challenge: async () => ({ data: { id: "challenge" } }),
            verify: async ({ code }) => {
                if (code !== "123456") return { error: new Error("Invalid code") };
                currentLevel = "aal2";
                return {};
            },
        },
    };
    const requests = [];
    const window = {
        location, scrollTo() {}, addEventListener() {},
        mytimeAuth: {
            pageUrl: path => path,
            getClient: () => ({ auth }),
            async mfaRequest(client, path, body) {
                requests.push(path);
                if (path === "status") return { email_available: true, preferred_method: preferred, verified };
                if (path === "email/verify" && body.code !== "123456") throw new Error("Invalid code");
            },
        },
    };
    await vm.runInNewContext(source, {
        window, location, URL, URLSearchParams, history: { replaceState() {} },
        document: { getElementById: element },
    });
    async function submit() {
        const form = element("reset-form");
        element("reset-password").value = element("reset-password-confirm").value = "new-password";
        form.submit({ currentTarget: form, preventDefault() {} });
        await new Promise(resolve => setImmediate(resolve));
    }
    async function verify(code) {
        element("code").value = code;
        const button = element("2fabutton.primary");
        await button.click({ currentTarget: button });
    }
    return { location, updates, session, submit, verify, requests, element };
}

test("recovery requires a valid code before updating the password", async () => {
    const page = await openAccount();
    assert.equal(page.location.hash, "#2fa");
    await page.verify("000000");
    await page.submit();
    assert.equal(page.updates.length, 0);
    await page.verify("123456");
    assert.equal(page.location.hash, "#reset");
    await page.submit();
    assert.equal(page.updates[0].password, "new-password");
    assert.equal(page.location.hash, "#login");
});

test("accounts without factors and existing AAL2 sessions skip the challenge", async () => {
    for (const options of [{ nextLevel: "aal1" }, { currentLevel: "aal2" }]) {
        const page = await openAccount(options);
        assert.equal(page.location.hash, "#reset");
        page.session.user.id = "bob";
        await page.submit();
        assert.equal(page.updates.length, 0);
    }
});

test("expired link cannot use an unrelated browser session", async () => {
    const page = await openAccount({ url: "?mode=reset#error=access_denied" });
    assert.equal(page.location.hash, "#forgot");
    await page.submit();
    assert.equal(page.updates.length, 0);
});

test("ordinary login still continues to the schedule after MFA", async () => {
    const page = await openAccount({ url: "" });
    await page.verify("123456");
    assert.equal(page.location.pathname, "/index.html");
});

test("a verified session retries AI Chat only once and preserves the prompt", async () => {
    for (const currentLevel of ["aal1", "aal2"]) {
        const open = next => openAccount({
            url: "?mfa=required&next=" + encodeURIComponent(next), verified: true, currentLevel,
        });
        const first = await open("/ai-chat.html?prompt=Plan%20my%20day");
        assert.equal(first.location.pathname, "/ai-chat.html");
        assert.equal(first.location.searchParams.get("prompt"), "Plan my day");
        const second = await open(first.location.pathname + first.location.search);
        assert.equal(second.location.pathname, "/account.html");
        assert.match(second.element("auth-status").textContent, /sign in again/);
    }
});

test("preferred email sign-in requires sending and verifying the code", async () => {
    const page = await openAccount({ url: "", preferred: "email" });
    assert.equal(page.element("send-email-code").hidden, false);
    assert.equal(page.element("code").disabled, true);
    await page.element("send-email-code").click();
    await page.verify("000000");
    assert.equal(page.location.hash, "#2fa");
    await page.verify("123456");
    assert.equal(page.location.pathname, "/index.html");
    assert.deepEqual(page.requests, ["status", "email/send", "email/verify", "email/verify"]);
});
