/**
 * Every state in the connect journey, including the ones nobody clicks through by hand.
 *
 * The table in docs/design/gateways-research/v1/mcp-connection-ux.md is the specification;
 * each `describe` below is one of its rows. The two invariants asserted repeatedly are the
 * ones that turn a bug into a lost connection or a lie: cancelling must not destroy a
 * working server, and no failure may read as a success.
 */
import {describe, expect, it} from "vitest"

import {
    adoptableEndpoint,
    cancelDeletesEndpoint,
    detectedAuthMode,
    isBusy,
    isConnected,
    journeyReducer,
    needsOwnOauthApp,
    oauthConfigFrom,
    oauthConfigReady,
    startJourney,
    startReconnect,
    type McpJourneyEvent,
    type McpJourneyState,
} from "../../src/mcpEndpoint/core/connectJourney"
import type {MCPServerProbe} from "../../src/mcpEndpoint/core/types"

const URL = "https://mcp.acme.test/"

const probe = (mode: "oauth" | "none" | "unknown"): MCPServerProbe => ({
    reachable: true,
    server_name: mode === "oauth" ? null : "Acme Tools",
    auth: {mode, scopes_offered: mode === "oauth" ? ["tools:list"] : []},
})

/** Replay a sequence onto a fresh journey. */
const run = (...events: McpJourneyEvent[]): McpJourneyState =>
    events.reduce(journeyReducer, startJourney())

/** The shortest path to a created row, for a server with the given auth mode. */
const upToCreated = (mode: "oauth" | "none" | "unknown"): McpJourneyEvent[] => [
    {type: "url_changed", url: URL},
    {type: "submit_url"},
    {type: "probe_succeeded", probe: probe(mode), suggestedName: "Acme Tools"},
    {type: "submit_name"},
    {type: "endpoint_created", endpointId: "mcp-1", slug: "acme-tools"},
]

/** Everything up to, but not including, the create landing. */
const beforeCreate = (mode: "oauth" | "none" | "unknown"): McpJourneyEvent[] =>
    upToCreated(mode).slice(0, -1)

/** The oauth path from a created row to the point consent is actually requested. */
const upToConsent = (): McpJourneyEvent[] => [
    ...upToCreated("oauth"),
    {type: "scopes_discovered", scopes: ["tools:list", "tools:call"]},
    {type: "submit_scopes"},
]

const connected = (): McpJourneyState =>
    run(...upToConsent(), {type: "consent_succeeded"}, {type: "saved"})

/** Replay a sequence and report the status after each step. */
const trace = (...events: McpJourneyEvent[]): string[] => {
    const statuses: string[] = []
    events.reduce((state, event) => {
        const next = journeyReducer(state, event)
        statuses.push(next.status)
        return next
    }, startJourney())
    return statuses
}

describe("the happy path", () => {
    it("goes URL, name, consent, connected without a second Connect action", () => {
        expect(
            trace(
                {type: "url_changed", url: URL},
                {type: "submit_url"},
                {type: "probe_succeeded", probe: probe("oauth"), suggestedName: "mcp.acme.test"},
                {type: "submit_name"},
                {type: "endpoint_created", endpointId: "mcp-1", slug: "acme"},
                {type: "scopes_discovered", scopes: ["tools:list"]},
                {type: "submit_scopes"},
                {type: "consent_succeeded"},
                {type: "saved"},
            ),
        ).toEqual([
            "url_entry",
            "checking_url",
            "naming",
            "creating",
            "discovering_scopes",
            "choosing_scopes",
            "awaiting_consent",
            "saving",
            "connected",
        ])
    })

    it("keeps the identity the create handed back", () => {
        const state = connected()

        expect(state.endpointId).toBe("mcp-1")
        expect(state.slug).toBe("acme-tools")
    })
})

describe("naming", () => {
    it("suggests, and lets discovery improve a suggestion nobody edited", () => {
        const state = run(
            {type: "url_changed", url: URL},
            {type: "submit_url"},
            {type: "probe_succeeded", probe: probe("none"), suggestedName: "Acme Tools"},
        )

        expect(state.name).toBe("Acme Tools")
        expect(state.nameTouched).toBe(false)
    })

    it("never overwrites a name the person edited", () => {
        const state = run(
            {type: "url_changed", url: URL},
            {type: "name_changed", name: "Acme (work)"},
            {type: "submit_url"},
            {type: "probe_succeeded", probe: probe("none"), suggestedName: "Acme Tools"},
        )

        expect(state.name).toBe("Acme (work)")
    })

    it("refuses to continue without a name", () => {
        const before = run(
            {type: "url_changed", url: URL},
            {type: "submit_url"},
            {type: "probe_succeeded", probe: probe("none"), suggestedName: ""},
        )

        expect(journeyReducer(before, {type: "submit_name"})).toBe(before)
    })

    it("refuses to check an empty URL", () => {
        const before = startJourney()

        expect(journeyReducer(before, {type: "submit_url"})).toBe(before)
    })
})

describe("Checking URL", () => {
    it("shows progress and keeps what was typed", () => {
        const state = run({type: "url_changed", url: URL}, {type: "submit_url"})

        expect(state.status).toBe("checking_url")
        expect(isBusy(state)).toBe(true)
        expect(state.url).toBe(URL)
    })

    it("explains a failure and retries without retyping", () => {
        const failed = run(
            {type: "url_changed", url: URL},
            {type: "submit_url"},
            {type: "probe_failed", error: "The server did not answer."},
        )

        expect(failed.status).toBe("check_failed")
        expect(failed.error).toBe("The server did not answer.")
        expect(failed.url).toBe(URL)

        expect(journeyReducer(failed, {type: "retry"}).status).toBe("checking_url")
    })

    it("keeps what the probe answered, so the failure can name its cause", () => {
        // The screen reads `problem.cause` to choose between "couldn't reach this server" and
        // "reached the address, but it isn't an MCP server". Dropping the probe here leaves
        // every failure wearing the unreachable wording, including the ones that answered.
        const failed = run(
            {type: "url_changed", url: URL},
            {type: "submit_url"},
            {
                type: "probe_failed",
                error: "The address answered, but not with an MCP handshake (HTTP 200).",
                probe: {
                    reachable: true,
                    auth: {mode: "unknown", scopes_offered: []},
                    problem: {
                        cause: "not_an_mcp_server",
                        message: "The address answered, but not with an MCP handshake (HTTP 200).",
                    },
                },
            },
        )

        expect(failed.probe?.problem?.cause).toBe("not_an_mcp_server")
    })

    it("carries no probe when the check never got an answer to carry", () => {
        // A thrown refusal and the client-side bound both fail without one, and the screen
        // falls back to the unreachable wording rather than reading a stale probe.
        const failed = run(
            {type: "url_changed", url: URL},
            {type: "submit_url"},
            {type: "probe_failed", error: "The server could not be checked."},
        )

        expect(failed.probe).toBeNull()
    })

    it("forgets the row it made once the address changes", () => {
        // The identity survived here, and the next submit continues from whatever row the
        // journey is already holding. So a person who connected one address, went back and
        // typed another was connected to the FIRST one under the second one's name: the row
        // they were told about pointed somewhere they had left behind (round 4, D111).
        const moved = run(...upToCreated("oauth"), {
            type: "url_changed",
            url: "https://other.test/",
        })

        expect(moved.endpointId).toBeNull()
        expect(moved.slug).toBeNull()
        expect(moved.createdHere).toBe(false)
    })

    it("keeps it when the address is re-entered unchanged", () => {
        // Pressing Change and typing nothing is not leaving the address, and the row that
        // belongs to it is still the right one.
        const same = run(...upToCreated("oauth"), {type: "url_changed", url: URL})

        expect(same.endpointId).toBe("mcp-1")
        expect(same.createdHere).toBe(true)
    })

    it("forgets what the probe said once the address changes", () => {
        const state = run(...beforeCreate("oauth").slice(0, 3), {
            type: "url_changed",
            url: "https://other.test/",
        })

        expect(state.probe).toBeNull()
        expect(state.status).toBe("url_entry")
    })
})

describe("which authentication the journey asks for", () => {
    it("reads the offered permissions when the probe discovered OAuth", () => {
        expect(run(...upToCreated("oauth")).status).toBe("discovering_scopes")
    })

    it("verifies straight away when the server needs no authentication", () => {
        expect(run(...upToCreated("none")).status).toBe("verifying")
    })

    it("asks rather than guesses when discovery was inconclusive", () => {
        // A 401 is not evidence of an API key, so this is a question, not a key field
        // presented as the obvious next step.
        expect(run(...upToCreated("unknown")).status).toBe("manual_auth")
    })
})

describe("Waiting for consent", () => {
    it("is a pending state, not a connected one", () => {
        const state = run(...upToConsent())

        expect(isBusy(state)).toBe(true)
        expect(isConnected(state)).toBe(false)
    })

    it("treats a cancelled consent as its own outcome, with no success message", () => {
        const state = run(...upToConsent(), {
            type: "consent_cancelled",
            error: "Authorization window closed before completion.",
        })

        expect(state.status).toBe("consent_cancelled")
        expect(isConnected(state)).toBe(false)
        expect(state.error).toContain("closed")
    })

    it("retries onto the same row, so a retry cannot duplicate the connection", () => {
        const cancelled = run(...upToConsent(), {
            type: "consent_cancelled",
            error: "cancelled",
        })
        const retried = journeyReducer(cancelled, {type: "retry"})

        expect(retried.status).toBe("choosing_scopes")
        expect(retried.endpointId).toBe("mcp-1")
        expect(retried.createdHere).toBe(true)
    })

    it("reports a refused authorization without losing the row", () => {
        const failed = run(...upToConsent(), {
            type: "consent_failed",
            error: "User declined",
        })

        expect(failed.status).toBe("consent_failed")
        expect(failed.endpointId).toBe("mcp-1")
        expect(journeyReducer(failed, {type: "retry"}).status).toBe("choosing_scopes")
    })
})

describe("a name the project has already taken", () => {
    it("goes back to the name, not to a generic retry", () => {
        // Retrying a create_failed would submit the same name and be refused the same way.
        const refused = run(...beforeCreate("oauth"), {
            type: "name_taken",
            error: "Another connection in this project already uses this name.",
        })

        expect(refused.status).toBe("naming")
        expect(refused.error).toContain("already uses this name")
    })

    it("keeps the URL and the probe, so only the name has to change", () => {
        const refused = run(...beforeCreate("oauth"), {type: "name_taken", error: "taken"})

        expect(refused.url).toBe(URL)
        expect(refused.probe).not.toBeNull()
    })

    it("clears the refusal as soon as the name is edited", () => {
        const refused = run(...beforeCreate("oauth"), {type: "name_taken", error: "taken"})
        const edited = journeyReducer(refused, {type: "name_changed", name: "Acme (work)"})

        expect(edited.error).toBeNull()
        expect(edited.nameTouched).toBe(true)
    })
})

describe("choosing scopes", () => {
    it("pre-checks everything the server offered", () => {
        const state = run(...upToCreated("oauth"), {
            type: "scopes_discovered",
            scopes: ["tools:list", "tools:call"],
        })

        expect(state.status).toBe("choosing_scopes")
        expect(state.scopesSelected).toEqual(["tools:list", "tools:call"])
    })

    it("lets one be dropped and put back", () => {
        const offered = run(...upToCreated("oauth"), {
            type: "scopes_discovered",
            scopes: ["tools:list", "tools:call"],
        })
        const narrowed = journeyReducer(offered, {
            type: "scope_toggled",
            scope: "tools:call",
        })

        expect(narrowed.scopesSelected).toEqual(["tools:list"])
        expect(
            journeyReducer(narrowed, {type: "scope_toggled", scope: "tools:call"}).scopesSelected,
        ).toEqual(["tools:list", "tools:call"])
    })

    it("offers a server with no scopes the same confirmation", () => {
        const state = run(...upToCreated("oauth"), {type: "scopes_discovered", scopes: []})

        expect(state.status).toBe("choosing_scopes")
        expect(state.scopesSelected).toEqual([])
    })

    it("explains a discovery failure and retries it", () => {
        const failed = run(...upToCreated("oauth"), {
            type: "scopes_failed",
            error: "Could not read this server's OAuth configuration.",
        })

        expect(failed.status).toBe("scopes_failed")
        expect(isConnected(failed)).toBe(false)
        expect(journeyReducer(failed, {type: "retry"}).status).toBe("discovering_scopes")
    })

    it("re-reads them on a reconnect, so a step-up is possible", () => {
        const reconnecting = startReconnect({
            id: "mcp-9",
            slug: "acme",
            name: "Acme",
            url: URL,
            authMode: "oauth",
        })
        const offered = journeyReducer(reconnecting, {
            type: "scopes_discovered",
            scopes: ["tools:list", "tools:call", "tools:write"],
        })

        expect(offered.scopesOffered).toContain("tools:write")
        expect(offered.scopesSelected).toContain("tools:write")
    })
})

describe("the scope checklist on the OAuth screen", () => {
    it("is filled from the probe, all checked, before anything is pressed", () => {
        const state = run(...beforeCreate("oauth").slice(0, -1))

        expect(state.status).toBe("naming")
        expect(state.scopesOffered).toEqual(["tools:list"])
        expect(state.scopesSelected).toEqual(["tools:list"])
    })

    it("keeps a scope the person unchecked when the server's list is read again", () => {
        const narrowed = run(
            {type: "url_changed", url: URL},
            {
                type: "probe_succeeded",
                probe: {
                    ...probe("oauth"),
                    auth: {mode: "oauth", scopes_offered: ["read", "write"]},
                },
                suggestedName: "Acme",
            },
            {type: "scope_toggled", scope: "write"},
            {type: "submit_name"},
            {type: "endpoint_created", endpointId: "mcp-1", slug: "acme"},
            {type: "scopes_discovered", scopes: ["read", "write", "admin"]},
        )

        // `write` stays unchecked; `admin` is new, so it starts checked like every scope.
        expect(narrowed.scopesSelected).toEqual(["read", "admin"])
    })

    it("is filled from a reconnect's check of its saved address", () => {
        const checked = journeyReducer(
            startReconnect({id: "e", slug: "s", name: "n", url: URL, authMode: "oauth"}),
            {type: "saved_url_probed", probe: probe("oauth")},
        )

        expect(checked.scopesSelected).toEqual(["tools:list"])
    })

    it("is forgotten with the address it was offered for", () => {
        const moved = run(...beforeCreate("oauth"), {
            type: "url_changed",
            url: "https://mcp.other.test/",
        })

        expect(moved.scopesOffered).toEqual([])
        expect(moved.scopesSelected).toEqual([])
    })
})

describe("an OAuth app the person registered", () => {
    it("is saved with the scopes as one setting, and only what applies to it", () => {
        const blank = run(...beforeCreate("oauth").slice(0, -1))
        expect(oauthConfigFrom(blank)).toEqual({
            client_id: null,
            client_secret_id: null,
            token_endpoint_auth_method: null,
            scopes: ["tools:list"],
        })

        const entered = journeyReducer(blank, {
            type: "oauth_client_changed",
            clientId: " app-from-github ",
            clientSecretId: "secret-1",
        })
        expect(oauthConfigFrom(entered)).toEqual({
            client_id: "app-from-github",
            client_secret_id: "secret-1",
            token_endpoint_auth_method: "client_secret_post",
            scopes: ["tools:list"],
        })

        // No secret is sent, so none is kept.
        const publicApp = journeyReducer(entered, {
            type: "oauth_client_changed",
            authMethod: "none",
        })
        expect(oauthConfigFrom(publicApp)).toMatchObject({
            client_secret_id: null,
            token_endpoint_auth_method: "none",
        })
    })

    it("is ready only with the secret its auth method sends", () => {
        const app = journeyReducer(run(...beforeCreate("oauth").slice(0, -1)), {
            type: "oauth_client_changed",
            clientId: "app-from-github",
            authMethod: "client_secret_basic",
        })
        expect(oauthConfigReady(app)).toBe(false)
        expect(
            oauthConfigReady(
                journeyReducer(app, {type: "oauth_client_changed", clientSecretId: "secret-1"}),
            ),
        ).toBe(true)
        expect(
            oauthConfigReady(
                journeyReducer(app, {type: "oauth_client_changed", authMethod: "none"}),
            ),
        ).toBe(true)
    })

    it("restores the scopes a reconnect asked for last time", () => {
        // Saved with `write` unchecked; the check of the saved address offers both again.
        const loaded = journeyReducer(
            startReconnect({id: "e", slug: "s", name: "n", url: URL, authMode: "oauth"}),
            {type: "oauth_client_loaded", config: {scopes: ["read"]}},
        )
        const checked = journeyReducer(loaded, {
            type: "saved_url_probed",
            probe: {...probe("oauth"), auth: {mode: "oauth", scopes_offered: ["read", "write"]}},
        })

        expect(checked.scopesOffered).toEqual(["read", "write"])
        expect(checked.scopesSelected).toEqual(["read"])
    })

    it("starts a reconnect on the app its row is saved with", () => {
        const loaded = journeyReducer(
            startReconnect({id: "e", slug: "s", name: "n", url: URL, authMode: "oauth"}),
            {
                type: "oauth_client_loaded",
                config: {client_id: "app-from-github", client_secret_id: "secret-1"},
            },
        )

        expect(loaded.oauthClientId).toBe("app-from-github")
        expect(loaded.oauthClientSecretId).toBe("secret-1")
        expect(loaded.savedOauthConfig).toBe("loaded")
    })

    it("takes its saved scopes over the all-checked default a check already applied", () => {
        // The check of the saved address answered first and checked everything.
        const checked = journeyReducer(
            startReconnect({id: "e", slug: "s", name: "n", url: URL, authMode: "oauth"}),
            {
                type: "saved_url_probed",
                probe: {
                    ...probe("oauth"),
                    auth: {mode: "oauth", scopes_offered: ["read", "write"]},
                },
            },
        )
        expect(checked.scopesSelected).toEqual(["read", "write"])
        expect(checked.savedOauthConfig).toBe("loading")

        const loaded = journeyReducer(checked, {
            type: "oauth_client_loaded",
            config: {scopes: ["read"]},
        })
        expect(loaded.scopesSelected).toEqual(["read"])
        expect(loaded.savedOauthConfig).toBe("loaded")
    })

    it("says when the saved settings could not be read, and reads them again", () => {
        const failed = journeyReducer(
            startReconnect({id: "e", slug: "s", name: "n", url: URL, authMode: "oauth"}),
            {type: "oauth_client_load_failed"},
        )
        expect(failed.savedOauthConfig).toBe("failed")
        expect(journeyReducer(failed, {type: "oauth_client_load_started"}).savedOauthConfig).toBe(
            "loading",
        )
    })

    it("is forgotten with the address it was entered for", () => {
        const entered = run(...beforeCreate("oauth"), {
            type: "oauth_client_changed",
            clientId: "app-from-github",
        })
        const moved = journeyReducer(entered, {type: "url_changed", url: "https://mcp.other.test/"})

        expect(moved.oauthClientId).toBe("")
    })

    it("is asked for where the server registers no clients", () => {
        const withRegistration = (registration: "dynamic" | "metadata" | "unavailable") => ({
            ...probe("oauth"),
            auth: {...probe("oauth").auth, registration},
        })

        expect(needsOwnOauthApp(withRegistration("unavailable"))).toBe(true)
        expect(needsOwnOauthApp(withRegistration("dynamic"))).toBe(false)
        expect(needsOwnOauthApp(withRegistration("metadata"))).toBe(false)
        expect(needsOwnOauthApp(null)).toBe(false)
    })
})

describe("cancelling after consent has succeeded", () => {
    it("deletes nothing, because the grant already exists", () => {
        // The exchange happens in the callback, server-side. By `saving` the provider has
        // issued the credential, so deleting the row here orphans it there.
        const saved = run(...upToConsent(), {type: "consent_succeeded"})

        expect(saved.status).toBe("saving")
        expect(isConnected(saved)).toBe(true)
        expect(cancelDeletesEndpoint(saved)).toBe(false)
    })

    it("still deletes a pending row that never got that far", () => {
        const waiting = run(...upToConsent())

        expect(cancelDeletesEndpoint(waiting)).toBe(true)
    })
})

describe("cancelling", () => {
    it("deletes the pending row this journey made", () => {
        expect(cancelDeletesEndpoint(run(...upToConsent()))).toBe(true)
    })

    it("deletes nothing before a row exists", () => {
        expect(cancelDeletesEndpoint(run({type: "url_changed", url: URL}))).toBe(false)
    })

    it("never deletes an existing connection during a reconnect", () => {
        const state = startReconnect({
            id: "mcp-9",
            slug: "acme",
            name: "Acme",
            url: URL,
            authMode: "oauth",
        })

        expect(state.status).toBe("discovering_scopes")
        expect(cancelDeletesEndpoint(state)).toBe(false)
    })

    it("never deletes a connection that already succeeded", () => {
        expect(cancelDeletesEndpoint(connected())).toBe(false)
    })
})

describe("repeated submission", () => {
    it("keeps the first row rather than claiming a second", () => {
        const first = run(...upToConsent())
        const again = journeyReducer(first, {
            type: "endpoint_created",
            endpointId: "mcp-1",
            slug: "acme-tools",
        })

        expect(again.endpointId).toBe("mcp-1")
        expect(again.createdHere).toBe(true)
    })

    it("does not claim ownership of a row it did not create", () => {
        const reconnecting = startReconnect({
            id: "mcp-9",
            slug: "acme",
            name: "Acme",
            url: URL,
            authMode: "oauth",
        })
        const after = journeyReducer(reconnecting, {
            type: "endpoint_created",
            endpointId: "mcp-9",
            slug: "acme",
        })

        expect(after.createdHere).toBe(false)
        expect(cancelDeletesEndpoint(after)).toBe(false)
    })
})

describe("the end of the journey", () => {
    it("stops at connected, with nothing left to draw", () => {
        // Success is the new row in the caller's list and nothing else (decision 26), so the
        // machine has no state after this one: no tool discovery, no screen reporting a
        // count, nothing to press. The sheet reads this status as its cue to close.
        const state = connected()

        expect(state.status).toBe("connected")
        expect(isConnected(state)).toBe(true)
        expect(state.error).toBeNull()
    })

    it("stays there when the bookkeeping reports twice", () => {
        // `finish` runs from an effect on `saving`, and a re-render that ran it again used to
        // restart tool discovery under the screen. There is nothing to restart now, and a
        // second report has to be the same answer.
        const state = connected()

        for (const event of [{type: "saved"}, {type: "retry"}] as McpJourneyEvent[]) {
            expect(journeyReducer(state, event).status).toBe("connected")
        }
    })
})

describe("manual authentication", () => {
    it("can be chosen, verified and connected", () => {
        const manual = run(...upToCreated("unknown"))
        const verifying = journeyReducer(manual, {type: "verify_started"})
        const saved = journeyReducer(verifying, {type: "verify_succeeded"})

        expect(verifying.status).toBe("verifying")
        expect(saved.status).toBe("saving")
        expect(journeyReducer(saved, {type: "saved"}).status).toBe("connected")
    })

    it("explains a rejected credential and retries the check", () => {
        const failed = run(
            ...upToCreated("unknown"),
            {type: "verify_started"},
            {type: "verify_failed", error: "The server refused that credential."},
        )

        expect(failed.status).toBe("verify_failed")
        expect(isConnected(failed)).toBe(false)
        // The retry is the caller re-submitting the credential, not a transition: `verifying`
        // is busy and nothing in the reducer drives it (D30).
        expect(journeyReducer(failed, {type: "retry"})).toBe(failed)
    })
})

describe("token revoked", () => {
    it("reconnects on the existing connection, preserving its identity", () => {
        const state = startReconnect({
            id: "mcp-9",
            slug: "acme",
            name: "Acme (main)",
            url: URL,
            authMode: "oauth",
        })

        expect(state.endpointId).toBe("mcp-9")
        expect(state.slug).toBe("acme")
        expect(state.name).toBe("Acme (main)")
        // The name is the person's, so discovery must not touch it on the way back.
        expect(state.nameTouched).toBe(true)
    })
})

describe("reconnecting a connection that authorizes with a key", () => {
    it("goes to the credential step, not to scope discovery", () => {
        // A key-authenticated connection has no scopes to re-read, and the connect route
        // refuses it outright, so scope discovery is a dead end on the only repair offered.
        const state = startReconnect({
            id: "mcp-9",
            slug: "acme",
            name: "Acme",
            url: URL,
            authMode: "api_key",
        })

        expect(state.status).toBe("manual_auth")
        expect(state.endpointId).toBe("mcp-9")
    })

    it("treats a connection needing nothing the same way", () => {
        const state = startReconnect({
            id: "mcp-9",
            slug: "acme",
            name: "Acme",
            url: URL,
            authMode: "none",
        })

        expect(state.status).toBe("manual_auth")
    })
})

describe("retrying a failure", () => {
    it("moves only where something will drive it", () => {
        // `creating` and `verifying` are busy states nothing re-invokes, so a retry that
        // moved there replaced the error with a spinner that never resolved and disabled both
        // buttons. Those two are retried by calling the operation again instead.
        const createFailed = run(...beforeCreate("oauth"), {
            type: "create_failed",
            error: "x",
        })
        expect(journeyReducer(createFailed, {type: "retry"})).toBe(createFailed)

        const verifyFailed = run(
            ...upToCreated("unknown"),
            {type: "verify_started"},
            {type: "verify_failed", error: "x"},
        )
        expect(journeyReducer(verifyFailed, {type: "retry"})).toBe(verifyFailed)
    })

    it("still moves from the failures whose target has one", () => {
        const checkFailed = run(
            {type: "url_changed", url: URL},
            {type: "submit_url"},
            {type: "probe_failed", error: "x"},
        )
        expect(journeyReducer(checkFailed, {type: "retry"}).status).toBe("checking_url")

        const scopesFailed = run(...upToCreated("oauth"), {type: "scopes_failed", error: "x"})
        expect(journeyReducer(scopesFailed, {type: "retry"}).status).toBe("discovering_scopes")
    })
})

describe("no failure reads as a success", () => {
    const failures: McpJourneyState[] = [
        run(
            {type: "url_changed", url: URL},
            {type: "submit_url"},
            {
                type: "probe_failed",
                error: "x",
            },
        ),
        run(...beforeCreate("oauth"), {type: "create_failed", error: "x"}),
        run(...upToConsent(), {type: "consent_cancelled", error: "x"}),
        run(...upToConsent(), {type: "consent_failed", error: "x"}),
        run(...upToCreated("unknown"), {type: "verify_failed", error: "x"}),
    ]

    it("leaves every failure disconnected and explained", () => {
        for (const state of failures) {
            expect(isConnected(state), state.status).toBe(false)
            expect(isBusy(state), state.status).toBe(false)
            expect(state.error, state.status).toBeTruthy()
        }
    })

    it("ignores a retry from a state that has nothing to retry", () => {
        const pending = run(...upToConsent())

        expect(journeyReducer(pending, {type: "retry"})).toBe(pending)
    })
})

describe("the row a refused name belongs to", () => {
    const row = (overrides: Record<string, unknown> = {}) => ({
        id: "mcp-1",
        slug: "acme-7mx",
        name: "Acme",
        data: {route: {base_url: "https://mcp.acme.test"}},
        ...overrides,
    })

    it("is the one whose name and address both match what is being connected", () => {
        expect(adoptableEndpoint([row()], {name: "Acme", url: "https://mcp.acme.test"})?.id).toBe(
            "mcp-1",
        )
    })

    it("ignores a trailing slash, the case and the surrounding space in the address", () => {
        // The create sends a trimmed URL and the row comes back as the API stored it, so the
        // two spellings of one address must not read as two servers.
        expect(
            adoptableEndpoint([row()], {name: "Acme", url: "  HTTPS://MCP.Acme.test/  "})?.id,
        ).toBe("mcp-1")
    })

    it("keeps the case of the path, which a server may tell apart", () => {
        const upper = row({data: {route: {base_url: "https://mcp.acme.test/MCP"}}})
        expect(
            adoptableEndpoint([upper], {name: "Acme", url: "https://mcp.acme.test/mcp"}),
        ).toBeNull()
        expect(
            adoptableEndpoint([upper], {name: "Acme", url: "https://MCP.acme.test/MCP/"})?.id,
        ).toBe("mcp-1")
    })

    it("compares names the way the API refuses them", () => {
        // The refusal this answers is the API's, which compares normalized names, so matching
        // the raw string would leave the dead end in place for exactly the names it refuses.
        expect(
            adoptableEndpoint([row()], {name: " acme ", url: "https://mcp.acme.test"}),
        ).toBeNull()
        expect(
            adoptableEndpoint([row({name: "Acme Prod"})], {
                name: "Acme-Prod",
                url: "https://mcp.acme.test",
            })?.id,
        ).toBe("mcp-1")
    })

    it("is nothing when the name matches a different server", () => {
        // A real collision. Continuing into that row would connect the person to a server they
        // did not name, which is worse than making them choose another label.
        expect(
            adoptableEndpoint([row()], {name: "Acme", url: "https://mcp.somewhere-else.test"}),
        ).toBeNull()
    })

    it("is nothing for a row with no address, no identity, or no list at all", () => {
        expect(adoptableEndpoint([row({data: {}})], {name: "Acme", url: URL})).toBeNull()
        expect(adoptableEndpoint([row({id: null})], {name: "Acme", url: URL})).toBeNull()
        expect(adoptableEndpoint([row({slug: ""})], {name: "Acme", url: URL})).toBeNull()
        expect(adoptableEndpoint(undefined, {name: "Acme", url: URL})).toBeNull()
        expect(adoptableEndpoint([row()], {name: "   ", url: URL})).toBeNull()
    })
})

describe("Abandoning one authorization attempt", () => {
    const waiting = (mode: "oauth" | "none" | "unknown" = "oauth") =>
        run(
            ...upToCreated(mode),
            {type: "scopes_discovered", scopes: ["tools:list"]},
            {type: "submit_scopes"},
        )

    it("goes back to the name, keeping it and the row", () => {
        // Cancelling the provider's window abandons an attempt, not the connection being
        // made: retyping the address and the name to try a second time is a punishment for
        // a sign-in someone closed.
        const state = journeyReducer(waiting(), {type: "consent_abandoned"})

        expect(state.status).toBe("naming")
        expect(state.name).toBe("Acme Tools")
        expect(state.endpointId).toBe("mcp-1")
        expect(state.error).toBeNull()
    })

    it("still owns the row it created, so cancelling the dialog still cleans it up", () => {
        const state = journeyReducer(waiting(), {type: "consent_abandoned"})

        expect(cancelDeletesEndpoint(state)).toBe(true)
    })

    it("does nothing for a reconnect, which has no screen behind it", () => {
        // A reconnect entered at scope discovery and chose nothing. There is no name step to
        // return to, and landing on one would offer to rename a working connection.
        const reconnecting = startReconnect({
            id: "mcp-9",
            slug: "acme-prod",
            name: "Acme (prod)",
            url: URL,
            authMode: "oauth",
        })

        expect(journeyReducer(reconnecting, {type: "consent_abandoned"})).toBe(reconnecting)
    })
})

describe("the authentication the person selects", () => {
    // The probe only suggests a mode. A server with OAuth metadata may also take a personal
    // token, and one that answered without a key may give more with one.
    const probed = (mode: "oauth" | "none" | "unknown") => beforeCreate(mode).slice(0, 3)

    it.each([
        ["oauth", "oauth"],
        ["none", "none"],
        ["unknown", "api_key"],
    ] as const)("starts from what the probe found (%s)", (found, expected) => {
        expect(detectedAuthMode(probe(found))).toBe(expected)
        expect(run(...probed(found)).authMode).toBe(expected)
    })

    it.each([
        ["oauth", "api_key", "manual_auth"],
        ["oauth", "none", "verifying"],
        ["none", "api_key", "manual_auth"],
        ["unknown", "none", "verifying"],
        ["unknown", "api_key", "manual_auth"],
        ["oauth", "oauth", "discovering_scopes"],
    ] as const)("detected %s, selected %s: the created row goes to %s", (found, mode, status) => {
        const state = run(
            ...probed(found),
            {type: "auth_mode_selected", mode},
            {type: "submit_name"},
            {type: "endpoint_created", endpointId: "mcp-1", slug: "acme-tools"},
        )
        expect(state.authMode).toBe(mode)
        expect(state.status).toBe(status)
    })

    it("offers OAuth only where the probe found it", () => {
        expect(run(...probed("oauth")).oauthOffered).toBe(true)
        expect(run(...probed("none")).oauthOffered).toBe(false)
        expect(run(...probed("unknown")).oauthOffered).toBe(false)

        const refused = journeyReducer(run(...probed("none")), {
            type: "auth_mode_selected",
            mode: "oauth",
        })
        expect(refused.authMode).toBe("none")
    })

    it("offers OAuth on a reconnect once its saved address is found to publish it", () => {
        const key = startReconnect({id: "e", slug: "s", name: "n", url: URL, authMode: "api_key"})
        expect(key.oauthOffered).toBe(false)
        expect(
            startReconnect({...{id: "e", slug: "s", name: "n", url: URL}, authMode: "oauth"})
                .oauthOffered,
        ).toBe(true)

        const checked = journeyReducer(key, {type: "saved_url_probed", probe: probe("oauth")})
        // Nothing else about the reconnect changes: it keeps its row, screen and mode, and
        // keeps what the check found for the card and the scope checklist.
        expect(checked).toEqual({
            ...key,
            oauthOffered: true,
            savedUrlProbe: probe("oauth"),
            scopesOffered: ["tools:list"],
            scopesSelected: ["tools:list"],
        })

        const switched = journeyReducer(checked, {type: "auth_mode_selected", mode: "oauth"})
        expect(switched.status).toBe("discovering_scopes")
        expect(switched.endpointId).toBe("e")
    })

    it("forgets a pending row made in the old mode, so the next press makes one in the new", () => {
        const state = run(...upToCreated("oauth"), {type: "consent_cancelled", error: "closed"})
        expect(cancelDeletesEndpoint(state)).toBe(true)

        const switched = journeyReducer(state, {type: "auth_mode_selected", mode: "api_key"})
        expect(switched.status).toBe("naming")
        expect(switched.endpointId).toBeNull()
        expect(switched.createdHere).toBe(false)
    })

    it("keeps the choice across a re-check of the same address", () => {
        const state = run(
            ...probed("oauth"),
            {type: "auth_mode_selected", mode: "api_key"},
            {type: "url_changed", url: URL},
            {type: "submit_url"},
            {type: "probe_succeeded", probe: probe("oauth"), suggestedName: "Acme Tools"},
        )
        expect(state.authMode).toBe("api_key")
    })

    it("drops the choice for a different address", () => {
        const state = run(
            ...probed("oauth"),
            {type: "auth_mode_selected", mode: "api_key"},
            {type: "url_changed", url: "https://other.test/mcp"},
            {type: "submit_url"},
            {type: "probe_succeeded", probe: probe("oauth"), suggestedName: "Other"},
        )
        expect(state.authMode).toBe("oauth")
    })

    it("drops an OAuth choice that a re-check no longer backs", () => {
        const state = run(
            ...probed("oauth"),
            {type: "auth_mode_selected", mode: "none"},
            {type: "auth_mode_selected", mode: "oauth"},
            {type: "url_changed", url: URL},
            {type: "submit_url"},
            {type: "probe_succeeded", probe: probe("none"), suggestedName: "Acme Tools"},
        )
        expect(state.authMode).toBe("none")
    })

    it("moves a reconnect to the screen of the new mode and keeps its row", () => {
        const oauth = startReconnect({id: "e", slug: "s", name: "n", url: URL, authMode: "oauth"})
        const key = journeyReducer(oauth, {type: "auth_mode_selected", mode: "api_key"})
        expect(key.status).toBe("manual_auth")
        expect(key.endpointId).toBe("e")

        const back = journeyReducer(key, {type: "auth_mode_selected", mode: "oauth"})
        // Saved with OAuth, so OAuth stays on offer after a switch away from it.
        expect(back.status).toBe("discovering_scopes")
        expect(back.endpointId).toBe("e")
    })
})

describe("an address with {secret}", () => {
    const FIRECRAWL = "https://mcp.firecrawl.dev/{secret}/v2/mcp"

    it("goes to the key screen without a check, because it needs its key to exist", () => {
        const state = run(
            {type: "url_changed", url: FIRECRAWL},
            {type: "url_secret_submitted", suggestedName: "mcp.firecrawl.dev"},
        )

        expect(state.status).toBe("naming")
        expect(state.authMode).toBe("api_key")
        expect(state.probe).toBeNull()
        expect(state.name).toBe("mcp.firecrawl.dev")
    })

    it("takes an edited address on the key screen and stays there", () => {
        const state = run(
            {type: "url_changed", url: "https://mcp.firecrawl.dev/v2/mcp"},
            {type: "submit_url"},
            {type: "probe_succeeded", probe: probe("none"), suggestedName: "Firecrawl"},
            {type: "auth_mode_selected", mode: "api_key"},
            {type: "url_edited", url: FIRECRAWL},
        )

        expect(state.status).toBe("naming")
        expect(state.url).toBe(FIRECRAWL)
        expect(state.authMode).toBe("api_key")
        expect(state.probe).not.toBeNull()
    })
})
