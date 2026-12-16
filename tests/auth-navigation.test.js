const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const source = fs.readFileSync(require.resolve("../frontend/auth.js"), "utf8");

async function openPage(path, level, verified) {
    const location = new URL(path, "https://example.org");
    const redirects = [];
    location.replace = destination => redirects.push(new URL(destination, location));
    const links = ["ai-chat.html?prompt=Plan%20today", "witnesses.html"].map(href => ({ href }));
    const requests = [];
    const session = { user: { id: "alice" }, access_token: "example" };
    const auth = {
        getSession: async () => ({ data: { session } }),
        mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: level } }) },
        onAuthStateChange() {},
    };
    const window = { supabase: { createClient: () => ({ auth }) } };
    vm.runInNewContext(source, {
        location, window, URL, URLSearchParams, Headers,
        document: {
            body: { dataset: { authRequired: "true" } },
            querySelector: () => null,
            querySelectorAll: selector => selector.startsWith("a[") ? links : [],
        },
        fetch: async route => {
            requests.push(route);
            return Response.json(route === "/api/mfa/status" ? { verified } : {});
        },
    });
    return { session: await window.mytimeAuth.ready, redirects, links, requests };
}

test("email and app sessions navigate to current AI Chat and Witnesses pages", async () => {
    for (const level of ["aal1", "aal2"]) {
        let page = await openPage("/index.html", level, true);
        for (const index of [0, 1, 0, 1]) {
            const url = new URL(page.links[index].href);
            assert.equal(url.searchParams.get("v"), "email-mfa");
            if (index === 0) assert.equal(url.searchParams.get("prompt"), "Plan today");
            page = await openPage(url, level, true);
            assert.equal(page.session.user.id, "alice");
            assert.deepEqual(page.redirects, []);
            assert.equal(page.requests.includes("/api/mfa/status"), level === "aal1");
        }
    }
});

test("an unverified session must still complete MFA", async () => {
    const page = await openPage("/ai-chat.html?v=email-mfa", "aal1", false);
    assert.equal(page.session, null);
    assert.equal(page.redirects.length, 1);
    assert.equal(page.redirects[0].pathname, "/account.html");
    assert.equal(page.redirects[0].searchParams.get("mfa"), "required");
});
