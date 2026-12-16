const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const source = fs.readFileSync(require.resolve("../frontend/security.js"), "utf8");

async function settings(configured = true) {
    const elements = new Map();
    function element(id) {
        if (!elements.has(id)) elements.set(id, {
            hidden: true, classList: { toggle() {} }, reset() {}, focus() {},
            setAttribute(name, value) { this[name] = value; },
            addEventListener(event, fn) { this[event] = fn; },
            querySelector(selector) { return element(id + selector); },
        });
        return elements.get(id);
    }
    const updates = [];
    const session = { user: { id: "alice" } };
    const auth = {
        getSession: async () => ({ data: { session } }),
        updateUser: async data => { updates.push(data); return {}; },
    };
    vm.runInNewContext(source, {
        document: { getElementById: element },
        mytimeAuth: {
            ready: Promise.resolve(session), getClient: () => ({ auth }),
            apiFetch: async path => {
                assert.equal(path, "/api/mfa/status");
                return Response.json({ email_configured: configured, preferred_method: "totp" });
            },
        },
    });
    await new Promise(resolve => setImmediate(resolve));
    element("change-password").click();
    element("current-password").value = "current";
    element("new-password").value = element("confirm-password").value = "new-password";
    const submit = () => element("change-password-form").submit({ preventDefault() {} });
    return { auth, element, updates, submit };
}

test("App defaults on, Email saves the preference, unavailable email stays disabled", async () => {
    const { element, updates } = await settings();
    assert.equal(element("mfa-app")["aria-pressed"], "true");
    await element("mfa-email").click();
    assert.equal(updates[0].data.mytime_mfa_method, "email");
    assert.equal(element("mfa-email")["aria-pressed"], "true");
    await element("mfa-app").click();
    assert.equal(updates[1].data.mytime_mfa_method, "totp");
    assert.equal((await settings(false)).element("mfa-email").disabled, true);
});

test("password changes reject mismatches and changed sessions", async () => {
    const { auth, element, updates, submit } = await settings();
    element("confirm-password").value = "different";
    await submit();
    assert.equal(updates.length, 0);
    element("confirm-password").value = "new-password";
    await submit();
    assert.equal(updates[0].current_password, "current");
    assert.equal(updates[0].password, "new-password");
    assert.equal(element("password-panel").hidden, true);
    auth.getSession = async () => ({ data: { session: null } });
    await submit();
    assert.equal(updates.length, 1);
});

test("Supabase can request an additional password verification code", async () => {
    const { auth, element, submit } = await settings();
    auth.updateUser = async () => ({ error: { code: "reauthentication_needed" } });
    auth.reauthenticate = async () => ({});
    await submit();
    assert.equal(element("password-code").disabled, false);
    element("password-code").value = "123456";
    auth.updateUser = async data => {
        assert.equal(data.nonce, "123456");
        return {};
    };
    await submit();
    assert.equal(element("password-status").textContent, "Password updated.");
});

test("an enrolled authenticator can verify a password change after email sign-in", async () => {
    const { auth, element, submit } = await settings();
    let verified = false;
    auth.mfa = {
        listFactors: async () => ({ data: { totp: [{ id: "app", status: "verified" }] } }),
        challengeAndVerify: async ({ factorId, code }) => {
            verified = factorId === "app" && code === "123456";
            return {};
        },
    };
    auth.updateUser = async () => verified ? {} : { error: { code: "insufficient_aal" } };
    await submit();
    assert.equal(element("password-code").disabled, false);
    element("password-code").value = "123456";
    await submit();
    assert.equal(element("password-status").textContent, "Password updated.");
});
