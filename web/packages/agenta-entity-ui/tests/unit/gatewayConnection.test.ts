/**
 * The saved `gateway_connection` entry — qa.md F10, F11, F12, F14, and F16.
 *
 * These cover the parts an author can lose silently: the read-only partition, a saved tool key
 * the provider catalog dropped, the connection swap, which must replace the entry of the same
 * account rather than appending a second, and several accounts of one integration.
 */
import {agentItemIdentity} from "@agenta/entities/workflow/commitDiff"
import {describe, expect, it} from "vitest"

import {
    partitionToolsByAccess,
    savedToolPermission,
    shownToolPermission,
    withStaleTools,
    type CatalogToolInfo,
} from "../../src/DrillInView/SchemaControls/integrationPolicy"
import {
    integrationItemRef,
    integrationTargetOf,
    removeIntegrationByRef,
} from "../../src/DrillInView/SchemaControls/agentTemplate/itemKinds/tool"
import {
    accountNameFromConnection,
    accountNameProblem,
    addGatewayConnectionAccount,
    buildGatewayConnectionEntry,
    buildIntegrationRows,
    distinctIntegrationRows,
    findIntegrationRow,
    findTargetConnection,
    integrationRowIndices,
    integrationRowLabel,
    parseGatewayConnection,
    removeIntegrationRow,
    secondAccountNames,
    setGatewayConnectionAccountName,
    setGatewayConnectionPermissions,
    setGatewayConnectionSource,
    uniqueAccountName,
    upsertGatewayConnection,
    type GatewayConnectionPermissions,
    type ParsedGatewayConnection,
} from "../../src/DrillInView/SchemaControls/toolUtils"

const view = (overrides: Partial<ParsedGatewayConnection> = {}): ParsedGatewayConnection => ({
    provider: "composio",
    integration: "github",
    connection: "github-work",
    permissions: {default: "deny", tools: {}},
    ...overrides,
})

const legacyTool = (name: string, permission?: string) => ({
    type: "function",
    function: {name},
    ...(permission ? {permission} : {}),
})

describe("parseGatewayConnection", () => {
    it("reads the saved entry from contracts section 1", () => {
        expect(
            parseGatewayConnection({
                type: "gateway_connection",
                connection: {provider: "composio", integration: "github", slug: "github-work"},
                policy: {
                    permissions: {
                        default: "deny",
                        tools: {
                            GET_ISSUE: "inherit",
                            CREATE_ISSUE: "ask",
                            DELETE_REPOSITORY: "deny",
                        },
                    },
                },
            }),
        ).toEqual(
            view({
                permissions: {
                    default: "deny",
                    tools: {GET_ISSUE: "inherit", CREATE_ISSUE: "ask", DELETE_REPOSITORY: "deny"},
                },
            }),
        )
    })

    it("refuses an entry missing a required routing field, rather than inventing one", () => {
        // contracts section 1 makes all three required, and the SDK refuses the same shape. A
        // repaired entry would look configured here and fail only when the agent runs.
        const missing = (connection: Record<string, unknown>) =>
            parseGatewayConnection({type: "gateway_connection", connection})
        expect(missing({integration: "github", slug: "work"})).toBe(null)
        expect(missing({provider: "composio", slug: "work"})).toBe(null)
        expect(missing({provider: "composio", integration: "github"})).toBe(null)
    })

    it("returns null for any other entry, including a legacy gateway one", () => {
        expect(parseGatewayConnection(legacyTool("tools__composio__github__GET_ISSUE__work"))).toBe(
            null,
        )
        expect(
            parseGatewayConnection({
                type: "gateway",
                integration: "github",
                action: "X",
                connection: "c",
            }),
        ).toBe(null)
        expect(parseGatewayConnection(null)).toBe(null)
    })

    it("reads an entry with no policy as the read-aware default", () => {
        const parsed = parseGatewayConnection({
            type: "gateway_connection",
            connection: {provider: "composio", integration: "linear", slug: "linear-main"},
        })
        expect(parsed?.permissions).toEqual({default: "inherit", tools: {}})
    })

    it("round trips through the builder", () => {
        const original = view({permissions: {default: "ask", tools: {GET_ISSUE: "allow"}}})
        expect(parseGatewayConnection(buildGatewayConnectionEntry(original))).toEqual(original)
    })
})

describe("a write applies to the entry as it was saved", () => {
    // The parser models only the fields this surface edits. Rebuilding the entry from that view
    // would drop everything else it carries, which is a silent rewrite of an author's config.
    const saved = {
        type: "gateway_connection",
        connection: {
            provider: "composio",
            integration: "github",
            slug: "github-work",
            note: "kept by hand",
        },
        policy: {permissions: {default: "deny", tools: {}}, note: "kept by hand"},
        render: {collapsed: true},
    }

    it("keeps fields the parser does not model", () => {
        const [next] = upsertGatewayConnection(
            [saved],
            view({connection: "github-personal", permissions: {default: "allow", tools: {}}}),
        ) as Record<string, unknown>[]
        expect(next.render).toEqual({collapsed: true})
        expect((next.policy as Record<string, unknown>).note).toBe("kept by hand")
        expect((next.connection as Record<string, unknown>).note).toBe("kept by hand")
    })

    it("still applies the change it was asked to make", () => {
        const [next] = upsertGatewayConnection(
            [saved],
            view({connection: "github-personal", permissions: {default: "allow", tools: {}}}),
        )
        expect(parseGatewayConnection(next)).toEqual(
            view({connection: "github-personal", permissions: {default: "allow", tools: {}}}),
        )
    })

    // The permission editor is the OTHER writer, and it edits far more often than the connection
    // swap does — a rebuild there would erase those fields on every preset click.
    it("keeps them through a permission edit too", () => {
        const [next] = setGatewayConnectionPermissions(
            [saved],
            {provider: "composio", integration: "github"},
            {default: "ask", tools: {CREATE_ISSUE: "deny"}},
        ) as Record<string, unknown>[]

        expect(next.render).toEqual({collapsed: true})
        expect((next.policy as Record<string, unknown>).note).toBe("kept by hand")
        expect((next.connection as Record<string, unknown>).note).toBe("kept by hand")
        expect(parseGatewayConnection(next)?.permissions).toEqual({
            default: "ask",
            tools: {CREATE_ISSUE: "deny"},
        })
    })
})

describe("agentItemIdentity for an integration entry", () => {
    const entry = buildGatewayConnectionEntry(view())

    it("is the change-set key of the entry, not the position", () => {
        expect(agentItemIdentity("tool", entry, 0)).toBe("gateway_connection:composio:github")
        expect(agentItemIdentity("tool", entry, 7)).toBe("gateway_connection:composio:github")
    })

    it("adds :{account} when the entry names an account, as the API key does", () => {
        const work = buildGatewayConnectionEntry(view({account: "work"}))
        expect(agentItemIdentity("tool", work, 0)).toBe("gateway_connection:composio:github:work")
    })

    it("gives two integrations two identities", () => {
        const other = buildGatewayConnectionEntry(view({integration: "linear", connection: "l"}))
        expect(agentItemIdentity("tool", other, 0)).not.toBe(agentItemIdentity("tool", entry, 0))
    })
})

describe("F10: the read-only and write partition", () => {
    const tools: CatalogToolInfo[] = [
        {key: "GET_ISSUE", readOnly: true},
        {key: "CREATE_ISSUE", readOnly: false},
        {key: "MYSTERY_TOOL"},
    ]

    it("comes from the catalog read_only flag", () => {
        const {readOnly, write} = partitionToolsByAccess(tools)
        expect(readOnly.map((t) => t.key)).toEqual(["GET_ISSUE"])
        expect(write.map((t) => t.key)).toEqual(["CREATE_ISSUE", "MYSTERY_TOOL"])
    })

    it("puts a tool with an absent flag in the write group", () => {
        const {write} = partitionToolsByAccess([{key: "MYSTERY_TOOL"}])
        expect(write.map((t) => t.key)).toEqual(["MYSTERY_TOOL"])
    })
})

describe("F11: the permission each tool shows and saves", () => {
    it("allow_reads shows as allow for reads and ask for everything else", () => {
        const permissions: GatewayConnectionPermissions = {default: "allow_reads", tools: {}}
        expect(shownToolPermission(permissions, {key: "FETCH_EMAILS", readOnly: true})).toBe(
            "allow",
        )
        expect(shownToolPermission(permissions, {key: "SEND_EMAIL", readOnly: false})).toBe("ask")
        expect(shownToolPermission(permissions, {key: "UNKNOWN"})).toBe("ask")
    })

    it("a tool with no entry of its own reads the entry default", () => {
        const permissions: GatewayConnectionPermissions = {default: "ask", tools: {}}
        expect(savedToolPermission(permissions, "ANY_TOOL")).toBe("ask")
    })
})

describe("integration rows", () => {
    it("renders one row per integration from a connection entry", () => {
        const tools = [buildGatewayConnectionEntry(view())]
        const rows = buildIntegrationRows(tools)
        expect(rows).toHaveLength(1)
        expect(rows[0].integration).toBe("github")
        expect(rows[0].entryIndices).toEqual([0])
        expect(rows[0].legacyIndices).toEqual([])
    })

    it("F12: a legacy gateway entry group renders as ONE row carrying its legacy entries", () => {
        const tools = [
            legacyTool("tools__composio__github__GET_ISSUE__github-work"),
            legacyTool("tools__composio__github__CREATE_ISSUE__github-work"),
            {
                type: "gateway",
                provider: "composio",
                integration: "linear",
                action: "CREATE_ISSUE",
                connection: "linear-main",
            },
        ]
        const rows = buildIntegrationRows(tools)
        expect(rows.map((r) => r.integration)).toEqual(["github", "linear"])
        // The badge keys on this: the row has legacy entries and no connection entry.
        expect(rows[0].entry).toBe(null)
        expect(rows[0].legacyIndices).toEqual([0, 1])
        expect(rows[0].legacyConnections).toEqual(["github-work"])
        expect(rows[1].legacyIndices).toEqual([2])
    })

    it("a half-migrated integration is one row holding both formats", () => {
        const tools = [
            buildGatewayConnectionEntry(view()),
            legacyTool("tools__composio__github__GET_ISSUE__github-work"),
        ]
        const rows = buildIntegrationRows(tools)
        expect(rows).toHaveLength(1)
        expect(rows[0].entryIndices).toEqual([0])
        expect(rows[0].legacyIndices).toEqual([1])
    })

    it("leaves every other tool kind out of the rows", () => {
        const rows = buildIntegrationRows([
            {type: "function", function: {name: "my_tool"}},
            {type: "reference", slug: "wf"},
            {type: "web_search_preview"},
        ])
        expect(rows).toEqual([])
    })
})

describe("F14: a saved tool key absent from the catalog", () => {
    const saved = buildGatewayConnectionEntry(
        view({permissions: {default: "deny", tools: {RETIRED_TOOL: "allow", GET_ISSUE: "ask"}}}),
    )

    it("stays in the parsed policy", () => {
        expect(parseGatewayConnection(saved)?.permissions.tools).toEqual({
            RETIRED_TOOL: "allow",
            GET_ISSUE: "ask",
        })
    })

    it("is still shown as a row, marked stale, when the catalog no longer lists it", () => {
        const parsed = parseGatewayConnection(saved) as ParsedGatewayConnection
        const catalog: CatalogToolInfo[] = [{key: "GET_ISSUE", readOnly: true}]
        const listed = withStaleTools(catalog, parsed.permissions)
        expect(listed).toEqual([
            {key: "GET_ISSUE", readOnly: true},
            {key: "RETIRED_TOOL", stale: true},
        ])
        // An absent read_only flag puts it in the write group, next to the other unknowns.
        expect(partitionToolsByAccess(listed).write.map((t) => t.key)).toEqual(["RETIRED_TOOL"])
    })

    it("marks nothing stale when the catalog still lists every saved key", () => {
        const parsed = parseGatewayConnection(saved) as ParsedGatewayConnection
        const catalog: CatalogToolInfo[] = [{key: "GET_ISSUE"}, {key: "RETIRED_TOOL"}]
        expect(withStaleTools(catalog, parsed.permissions)).toEqual(catalog)
    })

    it("does not rewrite the config", () => {
        // Reading and writing the entry back preserves the key the catalog dropped.
        const parsed = parseGatewayConnection(saved)
        expect(buildGatewayConnectionEntry(parsed as ParsedGatewayConnection)).toEqual(saved)
    })
})

describe("F16: choosing a different connection for a configured account", () => {
    const permissions: GatewayConnectionPermissions = {
        default: "ask",
        tools: {DELETE_REPOSITORY: "deny"},
    }
    const tools = [
        {type: "function", function: {name: "my_tool"}},
        buildGatewayConnectionEntry(view({permissions})),
    ]

    it("REPLACES the entry of the same account in one write and never appends a second", () => {
        const next = upsertGatewayConnection(
            tools,
            view({connection: "github-personal", permissions}),
        )
        expect(next).toHaveLength(2)
        const rows = buildIntegrationRows(next)
        expect(rows).toHaveLength(1)
        expect(rows[0].entry?.connection).toBe("github-personal")
    })

    it("keeps the policy the author already set and swaps the slug alone", () => {
        const next = upsertGatewayConnection(
            tools,
            view({connection: "github-personal", permissions}),
        )
        expect(parseGatewayConnection(next[1])?.permissions).toEqual(permissions)
    })

    it("keeps the entry in place rather than moving it to the end", () => {
        const next = upsertGatewayConnection(
            tools,
            view({connection: "github-personal", permissions}),
        )
        expect(next[0]).toEqual(tools[0])
    })

    it("appends when the integration has no entry yet", () => {
        const next = upsertGatewayConnection([tools[0]], view())
        expect(next).toHaveLength(2)
        expect(parseGatewayConnection(next[1])?.integration).toBe("github")
    })

    it("adds a second entry for a DIFFERENT integration", () => {
        const next = upsertGatewayConnection(tools, view({integration: "linear", connection: "l"}))
        expect(buildIntegrationRows(next).map((r) => r.integration)).toEqual(["github", "linear"])
    })

    it("replaces only the entry whose account matches, and APPENDS for another account", () => {
        const two = [
            buildGatewayConnectionEntry(view({account: "work", connection: "github-work"})),
            buildGatewayConnectionEntry(view({account: "home", connection: "github-home"})),
        ]
        const swapped = upsertGatewayConnection(
            two,
            view({account: "home", connection: "github-other"}),
        )
        expect(swapped).toHaveLength(2)
        expect(parseGatewayConnection(swapped[0])?.connection).toBe("github-work")
        expect(parseGatewayConnection(swapped[1])?.connection).toBe("github-other")

        const appended = upsertGatewayConnection(
            two,
            view({account: "oss", connection: "github-oss"}),
        )
        expect(appended).toHaveLength(3)
    })
})

describe("several accounts of one integration", () => {
    const gmail = (overrides: Partial<ParsedGatewayConnection> = {}): ParsedGatewayConnection =>
        view({integration: "gmail", connection: "gmail-main-7mx", ...overrides})
    const slack = buildGatewayConnectionEntry(
        view({integration: "slack", connection: "slack-main-q2c"}),
    )
    const names: Record<string, string> = {
        "gmail-main-7mx": "Gmail (work)",
        "gmail-secondary-xyz": "Gmail (personal)",
    }
    const nameOf = (slug: string) => names[slug]

    it("reads and writes the account name on the entry", () => {
        const entry = buildGatewayConnectionEntry(gmail({account: "work"}))
        expect(entry).toMatchObject({type: "gateway_connection", account: "work"})
        expect(parseGatewayConnection(entry)?.account).toBe("work")
        // An entry without an account keeps today's shape: no `account` key at all.
        expect("account" in buildGatewayConnectionEntry(gmail())).toBe(false)
    })

    it("adding a second account names BOTH entries and keeps the first one's policy", () => {
        const policy = {default: "ask" as const, tools: {GMAIL_SEND_EMAIL: "deny" as const}}
        const tools = [buildGatewayConnectionEntry(gmail({permissions: policy})), slack]
        const rows = buildIntegrationRows(tools).filter((r) => r.integration === "gmail")
        const {account, existingAccount} = secondAccountNames(rows, nameOf, {
            slug: "gmail-secondary-xyz",
            name: "Gmail (personal)",
        })
        expect({account, existingAccount}).toEqual({account: "personal", existingAccount: "work"})

        const next = addGatewayConnectionAccount(
            tools,
            gmail({account, connection: "gmail-secondary-xyz"}),
            existingAccount,
        )
        expect(next).toHaveLength(3)
        expect(parseGatewayConnection(next[0])).toMatchObject({
            account: "work",
            permissions: policy,
        })
        expect(next[1]).toEqual(slack)
        expect(parseGatewayConnection(next[2])).toMatchObject({
            account: "personal",
            connection: "gmail-secondary-xyz",
        })
    })

    it("naming the first entry under a limit keeps its policy within the limit", () => {
        // The builder takes ask or deny only, and naming the entry changes it.
        const policy = {default: "allow" as const, tools: {GMAIL_SEND_EMAIL: "deny" as const}}
        const tools = [buildGatewayConnectionEntry(gmail({permissions: policy}))]
        const next = addGatewayConnectionAccount(
            tools,
            gmail({account: "personal", connection: "gmail-secondary-xyz"}),
            "work",
            ["ask", "deny"],
        )
        expect(parseGatewayConnection(next[0])).toMatchObject({
            account: "work",
            permissions: {default: "ask", tools: {GMAIL_SEND_EMAIL: "deny"}},
        })
    })

    it("adding a per-person entry under a limit keeps the named entry within the limit", () => {
        const policy = {default: "allow" as const, tools: {}}
        const tools = [buildGatewayConnectionEntry(gmail({permissions: policy}))]
        const next = addGatewayConnectionAccount(
            tools,
            gmail({connection: "", accountSource: "user"}),
            "work",
            ["ask", "deny"],
        )
        expect(parseGatewayConnection(next[0])).toMatchObject({
            account: "work",
            permissions: {default: "ask", tools: {}},
        })
        expect(parseGatewayConnection(next[1])?.accountSource).toBe("user")
    })

    it("shows one row per entry, labeled with the account, and counts the app once", () => {
        const tools = [
            buildGatewayConnectionEntry(gmail({account: "work"})),
            buildGatewayConnectionEntry(gmail({account: "personal", connection: "gmail-2"})),
            slack,
        ]
        const rows = buildIntegrationRows(tools)
        expect(rows.map((r) => [r.integration, r.account, r.entryIndices])).toEqual([
            ["gmail", "work", [0]],
            ["gmail", "personal", [1]],
            ["slack", undefined, [2]],
        ])
        expect(rows.map((r) => integrationRowLabel(r.integration, r.account))).toEqual([
            "gmail · work",
            "gmail · personal",
            "slack",
        ])
        expect(distinctIntegrationRows(rows).map((r) => r.integration)).toEqual(["gmail", "slack"])
    })

    it("opens, renames and removes each account by its own key", () => {
        const tools = [
            buildGatewayConnectionEntry(gmail({account: "work"})),
            buildGatewayConnectionEntry(gmail({account: "personal", connection: "gmail-2"})),
        ]
        const ref = integrationItemRef({
            provider: "composio",
            integration: "gmail",
            account: "work",
        })
        expect(ref.key).toBe("gateway_connection:composio:gmail:work")
        const target = integrationTargetOf(ref)
        expect(target).toEqual({provider: "composio", integration: "gmail", account: "work"})
        expect(
            integrationTargetOf(integrationItemRef({provider: "composio", integration: "x"})),
        ).toEqual({provider: "composio", integration: "x"})

        const renamed = setGatewayConnectionAccountName(tools, target!, "office")
        expect(parseGatewayConnection(renamed[0])?.account).toBe("office")
        expect(renamed[1]).toEqual(tools[1])

        const removed = removeIntegrationByRef(tools, ref)
        expect(removed).toEqual([tools[1]])
    })

    it("swaps the connection of one account and leaves the other account alone", () => {
        const tools = [
            buildGatewayConnectionEntry(gmail({account: "work"})),
            buildGatewayConnectionEntry(gmail({account: "personal", connection: "gmail-2"})),
        ]
        const next = setGatewayConnectionSource(
            tools,
            {provider: "composio", integration: "gmail", account: "personal"},
            {accountSource: "agent", slug: "gmail-3"},
        )
        expect(parseGatewayConnection(next[0])?.connection).toBe("gmail-main-7mx")
        expect(parseGatewayConnection(next[1])).toMatchObject({
            account: "personal",
            connection: "gmail-3",
        })
    })

    it("mixes a shared entry and a per-person entry, which starts with no name", () => {
        const tools = [buildGatewayConnectionEntry(gmail({accountSource: "user", connection: ""}))]
        const rows = buildIntegrationRows(tools)
        // The per-person entry has no connection name: it is not named here.
        const {account, existingAccount} = secondAccountNames(rows, nameOf, {
            slug: "gmail-main-7mx",
            name: "Gmail (work)",
        })
        expect({account, existingAccount}).toEqual({account: "work", existingAccount: undefined})
        const next = addGatewayConnectionAccount(tools, gmail({account}), existingAccount)
        const after = buildIntegrationRows(next)
        expect(after.map((r) => [r.account, r.entry?.accountSource])).toEqual([
            [undefined, "user"],
            ["work", undefined],
        ])
        // The author must name it before the SDK accepts the revision.
        expect(accountNameProblem("", ["work"])).toBe("required")
        const named = setGatewayConnectionAccountName(
            next,
            {provider: "composio", integration: "gmail"},
            "mine",
        )
        expect(
            findIntegrationRow(buildIntegrationRows(named), {
                provider: "composio",
                integration: "gmail",
                account: "mine",
            })?.entry?.accountSource,
        ).toBe("user")
    })

    it("checks names the way the SDK does: pattern and uniqueness", () => {
        expect(accountNameProblem("work", [])).toBeNull()
        expect(accountNameProblem("work_2-b", [])).toBeNull()
        expect(accountNameProblem("Work", [])).toBe("invalid")
        expect(accountNameProblem("-work", [])).toBe("invalid")
        expect(accountNameProblem("a".repeat(33), [])).toBe("invalid")
        expect(accountNameProblem("work", ["work"])).toBe("taken")
    })

    it("prefills a name from the connection name and keeps it unique", () => {
        expect(accountNameFromConnection("Gmail (secondary)")).toBe("secondary")
        expect(accountNameFromConnection("Gmail (Sales Team)")).toBe("sales-team")
        expect(accountNameFromConnection("My Gmail")).toBe("my-gmail")
        expect(accountNameFromConnection("()")).toBe("")
        expect(accountNameFromConnection("Work --")).toBe("work")
        expect(accountNameFromConnection("-".repeat(50))).toBe("")
        expect(accountNameFromConnection(`a${"-".repeat(100_000)}b`)).toBe("a")
        expect(uniqueAccountName("gmail", ["gmail"])).toBe("gmail-2")
        expect(uniqueAccountName("gmail", ["gmail", "gmail-2"])).toBe("gmail-3")
        // Two connections both named "Gmail" get two names.
        const rows = buildIntegrationRows([buildGatewayConnectionEntry(gmail())])
        expect(secondAccountNames(rows, () => "Gmail", {slug: "gmail-2", name: "Gmail"})).toEqual({
            account: "gmail-2",
            existingAccount: "gmail",
        })
    })
})

describe("a revision that already holds two entries for one integration", () => {
    // The SDK refuses this shape, so it can only arrive by hand. The surface must not hide it,
    // and removing the integration must clear both — otherwise the row returns with a policy the
    // author believes they deleted.
    const duplicated = [
        buildGatewayConnectionEntry(view({permissions: {default: "deny", tools: {}}})),
        {type: "function", function: {name: "my_tool"}},
        buildGatewayConnectionEntry(
            view({connection: "other", permissions: {default: "allow", tools: {}}}),
        ),
    ]

    it("still reads as ONE row, holding both positions", () => {
        const rows = buildIntegrationRows(duplicated)
        expect(rows).toHaveLength(1)
        expect(rows[0].entryIndices).toEqual([0, 2])
        // The first entry is the one shown; the last must not silently win.
        expect(rows[0].entry?.connection).toBe("github-work")
    })

    it("is removed completely, not down to one leftover entry", () => {
        const [row] = buildIntegrationRows(duplicated)
        const next = removeIntegrationRow(duplicated, row)
        expect(next).toEqual([duplicated[1]])
        expect(buildIntegrationRows(next)).toEqual([])
    })

    it("removing an integration also clears its legacy entries", () => {
        const mixed = [
            buildGatewayConnectionEntry(view()),
            legacyTool("tools__composio__github__GET_ISSUE__github-work"),
            {type: "function", function: {name: "my_tool"}},
        ]
        const [row] = buildIntegrationRows(mixed)
        expect(removeIntegrationRow(mixed, row)).toEqual([mixed[2]])
    })

    it("reports every position the row occupies, entries and legacy alike", () => {
        const mixed = [...duplicated, legacyTool("tools__composio__github__GET_ISSUE__github-work")]
        expect(integrationRowIndices(buildIntegrationRows(mixed)[0])).toEqual([0, 2, 3])
    })
})

describe("findTargetConnection", () => {
    // A slug is unique only WITHIN a provider and integration; on the slug alone the permission
    // drawer's header badge showed another integration's connection state as this one's.
    const conn = (integration: string, slug: string, provider = "composio") =>
        ({
            id: `conn-${integration}-${slug}`,
            slug,
            name: slug,
            provider_key: provider,
            integration_key: integration,
            flags: {is_active: true, is_valid: true},
        }) as unknown as Parameters<typeof findTargetConnection>[0][number]

    const shared = [conn("github", "work"), conn("linear", "work")]

    it("picks the connection belonging to the target integration", () => {
        expect(
            findTargetConnection(shared, {provider: "composio", integration: "linear"}, "work"),
        ).toMatchObject({integration_key: "linear"})
    })

    it("does not return another integration's connection with the same slug", () => {
        expect(
            findTargetConnection(shared, {provider: "composio", integration: "github"}, "work"),
        ).toMatchObject({integration_key: "github"})
    })

    it("distinguishes two providers offering the same integration and slug", () => {
        const providers = [conn("github", "work", "composio"), conn("github", "work", "nango")]
        expect(
            findTargetConnection(providers, {provider: "nango", integration: "github"}, "work"),
        ).toMatchObject({provider_key: "nango"})
    })

    it("finds nothing when the integration has no connection under that slug", () => {
        expect(
            findTargetConnection(shared, {provider: "composio", integration: "slack"}, "work"),
        ).toBeUndefined()
    })

    it("finds nothing for an empty slug, rather than the first connection", () => {
        expect(
            findTargetConnection(shared, {provider: "composio", integration: "github"}, ""),
        ).toBeUndefined()
    })
})
