const mytimeAuth = (() => {
    let clientPromise;
    let currentSession = null;
    let redirecting = false;

    // Older cached HTML still loads the authenticator-only sign-in script.
    // Use a distinct URL for the document itself, including calendar shortcuts.
    function pageUrl(path) {
        const url = new URL(path, location.href);
        if (url.origin === location.origin && url.pathname.endsWith(".html")) {
            url.searchParams.set("v", "email-mfa");
        }
        return url.href;
    }

    for (const link of document.querySelectorAll('a[href*=".html"]')) {
        link.href = pageUrl(link.href);
    }

    function getClient() {
        if (!clientPromise) {
            clientPromise = (async () => {
                if (!window.supabase?.createClient) {
                    throw new Error("Supabase's browser library could not be loaded.");
                }
                const response = await fetch("/api/config");
                const config = await response.json().catch(() => ({}));
                if (!response.ok) {
                    throw new Error(config.detail || "Could not load Supabase configuration.");
                }
                return window.supabase.createClient(
                    config.supabase_url,
                    config.supabase_anon_key,
                );
            })();
        }
        return clientPromise;
    }

    function redirectToLogin(mfaRequired = false) {
        if (redirecting) return;
        redirecting = true;
        const next = `${location.pathname}${location.search}${location.hash}`;
        const params = new URLSearchParams({ next });
        if (mfaRequired) {
            params.set("mfa", "required");
        }
        location.replace(pageUrl(`/account.html?${params}`));
    }

    async function mfaRequest(client, path, body) {
        const { data, error } = await client.auth.getSession();
        if (error) {
            throw error;
        }
        if (!data.session) {
            throw new Error("Please sign in again.");
        }
        const response = await fetch(`/api/mfa/${path}`, {
            cache: "no-store",
            method: body === undefined ? "GET" : "POST",
            headers: {
                "Authorization": `Bearer ${data.session.access_token}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(typeof result.detail === "string" ? result.detail : "Could not complete verification.");
        }
        return result;
    }

    async function initializePage() {
        if (document.body.dataset.authRequired !== "true") {
            return null;
        }
        const client = await getClient();
        const { data, error } = await client.auth.getSession();
        if (error) {
            throw error;
        }
        currentSession = data.session;
        if (!currentSession) {
            redirectToLogin();
            return null;
        }

        const { data: assurance, error: assuranceError } =
            await client.auth.mfa.getAuthenticatorAssuranceLevel();
        if (assuranceError) {
            throw assuranceError;
        }
        if (assurance.currentLevel !== "aal2" && !(await mfaRequest(client, "status")).verified) {
            redirectToLogin(true);
            return null;
        }

        const url = new URL(location.href);
        if (url.searchParams.has("_authRetry")) {
            url.searchParams.delete("_authRetry");
            history.replaceState(history.state, "", url);
        }
        const user = currentSession.user;
        const name = user.user_metadata?.username || user.email || "Account";
        const avatar = document.querySelector(".account .avatar");
        if (avatar) {
            avatar.textContent = name.slice(0, 2).toUpperCase();
            avatar.title = name;
            avatar.setAttribute("aria-label", name);
        }

        document.querySelectorAll(".account button.quiet").forEach((button) => {
            button.removeAttribute("aria-disabled");
            button.addEventListener("click", async () => {
                button.disabled = true;
                const { error: signOutError } = await client.auth.signOut();
                if (signOutError) {
                    button.disabled = false;
                    window.alert(signOutError.message);
                    return;
                }
                location.replace(pageUrl("/account.html"));
            });
        });

        client.auth.onAuthStateChange((event, session) => {
            currentSession = session;
            if (event === "SIGNED_OUT") {
                redirectToLogin();
            }
        });
        return currentSession;
    }

    const ready = initializePage().catch((error) => {
        console.error("Could not initialize authentication:", error);
        return null;
    });

    return {
        ready,
        pageUrl,
        getClient,
        mfaRequest,
        async apiFetch(path, options = {}) {
            if (!(await ready)) {
                throw new Error("Could not confirm your session. Please sign in again.");
            }
            const client = await getClient();
            const { data, error } = await client.auth.getSession();
            if (error) {
                throw error;
            }
            currentSession = data.session;
            if (!currentSession) {
                redirectToLogin();
                throw new Error("Please sign in to continue.");
            }

            const headers = new Headers(options.headers || {});
            headers.set("Authorization", `Bearer ${currentSession.access_token}`);
            const response = await fetch(path, { ...options, headers });
            if (response.status === 401) {
                await client.auth.signOut();
                redirectToLogin();
            } else if (response.status === 403) {
                const errorBody = await response.clone().json().catch(() => ({}));
                if (errorBody.detail === "Complete multi-factor authentication to continue.") {
                    redirectToLogin(true);
                }
            }
            return response;
        },
    };
})();

window.mytimeAuth = mytimeAuth;
