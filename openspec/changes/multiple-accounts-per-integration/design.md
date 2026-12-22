# Design: several accounts of one integration on one agent

## Context

### Terms

- **Connection**: a project resource that holds one authorized account at a provider, for
  example one Gmail mailbox authorized through Composio. It has a `slug` and a name.
- **Entry**: one `gateway_connection` item in the agent's `tools` list. It points at one
  connection by slug and holds a permission policy.
- **Account**: in this change, the name an agent uses for one of its entries, for example
  `work`. The model sees it. The connection slug stays hidden from the model.
- **Account entry**: an entry with `account`. The other state is "an entry without
  `account`"; it is not an account.

The word "account" already has other meanings near this field. Each layer keeps one word:

| Word | Meaning | Where |
| --- | --- | --- |
| `account` (new) | The author's name for one entry. | Entry, `run_tool` argument, policy entry, change-set key |
| `account_source` | Whose connection fills the entry: the project connection or the run person's own. | `connection.account_source` on the entry |
| provider account ID | The Composio connected account behind a connection. | API only (`contracts.md` sections 1 and 7) |
| `GatewayConnectionAccount` | Frontend type for the slug or `user` choice. Renamed to `GatewayConnectionSource` in this change, so it does not read as the new field. | `toolUtils.ts` |
| "Shared account", "Your account" | UI labels for the connection picker: which connection, or the person's own sign-in. | `IntegrationAccountBlock`, `entityUi.accountSwitch` |
| `account_choices`, `accountChoice` | The person's own sign-in choices. | API `core/account_choices`, `@agenta/entities/accountChoice` |

The UI label of the new field and of the "add another" action must differ from the picker
labels above. Task 5.1 draws both next to the picker on the canvas.

### What happens today

The project side already supports several connections per integration.

- The unique key of a connection is `(project_id, provider_key, integration_key, slug)`
  (`api/oss/src/dbs/postgres/gateway/connections/dbes.py:42-48`).
- The connect drawer names a second Gmail connection "Gmail (secondary)" with a slug such as
  `gmail-secondary-xyz` (`web/packages/agenta-entity-ui/src/gatewayTool/drawers/ConnectDrawer.tsx:66-82`).
- The settings Tools table shows one row per connection
  (`web/packages/agenta-settings-ui/src/tools/GatewayToolsSection.tsx:226`).
- A connection stores no account email or other account label. The Composio adapter reads
  only the account status (`api/oss/src/core/gateway/connections/providers/composio/adapter.py:316-332`).

The API resolves and runs by slug, so it already handles any number of connections.

- `/tools/resolve` resolves each entry by provider, integration and slug
  (`api/oss/src/core/tools/service.py:522-575`, `:625-669`).
- `run_gateway_tool` picks the Composio connected account from the connection row that the
  call context names by slug (`api/oss/src/core/tools/service.py:848-908`).

Every layer above the API keys by integration name, so one agent holds one connection per
integration.

| Layer | Today | Evidence |
| --- | --- | --- |
| Saved config check | A second entry for the same provider and integration raises "Duplicate gateway connection entry". | `sdks/python/agenta/sdk/agents/tools/compat.py:155-178` |
| Change-set key | `gateway_connection:<provider>:<integration>`. A second entry fails with `ITEM_ALREADY_EXISTS`. | `api/oss/src/core/workflows/change_set.py:125-128`, `:458` |
| SDK resolver | Slices and the resolved policy are maps keyed by integration. A second slice overwrites the first. | `sdks/python/agenta/sdk/agents/platform/gateway.py:441-495` |
| Wire | `gatewayPolicy.integrations` is keyed by integration and holds one `connection`. | `sdks/python/agenta/sdk/agents/wire_models.py:369-398`, `services/runner/src/protocol.ts:754-775` |
| Runner | `normalizeGatewayPolicy` stores one entry per key. `planGatewayRun` reads `integration` and `tool` from the model and takes the connection from the entry. | `services/runner/src/tools/gateway-policy.ts:154-192`, `:296-358` |
| Model tools | `run_tool` takes `integration`, `tool`, `arguments`. `search_tools` takes `query` and an optional `integration`. Neither names an account. | `sdks/python/agenta/sdk/agents/platform/gateway.py:100-165` |
| Prompt | "Connected integrations" lists integration names only. | `sdks/python/agenta/sdk/agents/platform_instructions.py:326-352` |
| Playground | The upsert replaces the entry of the same integration. The list renders the first entry per integration. The add drawer shows a radio chooser that swaps the slug. | `web/packages/agenta-entity-ui/.../SchemaControls/toolUtils.ts:198-202`, `:240-251`, `:334-372`; `AgentIntegrationDrawer.tsx:100-205` |
| Builder agent | Told "One entry per integration is the limit". The `commit_revision` key text names only the plain key form. | `sdks/python/agenta/sdk/agents/adapters/agenta_builtins.py:151-153`; key form in `op_catalog.py` (`_TARGET_AND_OPERATIONS`) |

The legacy per-tool `gateway` entry can point at two connections of one integration, but its
default tool names collide (`gmail__GMAIL_SEND_EMAIL` twice) unless the author names every
entry by hand (`api/oss/src/core/tools/service.py:706`). It is not a usable workaround.

## Goals / Non-Goals

**Goals:**

- One agent uses two or more connections of one integration, each with its own permissions.
- The model chooses the account by a name the author controls.
- The model never sends from the wrong account by default.
- Agents with one connection per integration see no change in config, keys, wire payload,
  prompt or behavior.

**Non-Goals:**

- Reading the account email or display name from the provider. A connection does not store
  it today, and Composio does not return it in a uniform way.
- Automations and triggers. They still pick one connection per integration.
- Letting the model see or pass a connection slug.
- One entry that holds several connections. Each account stays its own entry.

## Decisions

### 1. How the model selects the account

| Option | How it works | Trade-off |
| --- | --- | --- |
| A. Account inside `integration` | The model passes `integration: "gmail.work"`. | No schema change. Mixes two meanings in one field, and search by `integration: "gmail"` no longer matches. |
| **B. New `account` argument** | `run_tool` takes an optional `account`. The model passes it when the entries of an integration carry `account`. | Clear meaning per field. Search and catalog stay per integration. |
| C. One tool pair per account | The agent gets `run_tool_gmail_work` and so on. | No new argument. Tool count grows with accounts, and adding an account changes the session fingerprint. |

**Choice: B.** The integration still names the catalog, and the account names the mailbox.

Only `run_tool` gets the argument. `search_tools` stays `query` plus optional `integration`,
because search runs per integration and each hit already lists its `accounts` (decision 5).

The SDK adds `account` to the `run_tool` schema only when at least one entry of the agent has
an `account`. Every other agent keeps today's `customTools`, so its run payload and session
fingerprint do not change. The first `account` on an agent changes its schema once.

### 2. Which name the model sees for an account

| Option | How it works | Trade-off |
| --- | --- | --- |
| A. The connection slug | The model sees `gmail-secondary-xyz`. | No new field. The name has a random suffix and means nothing to the model or the author. It also breaks the rule that the model never sees a slug. |
| B. The connection name | The model sees "Gmail (secondary)". | No new field. A rename in settings changes agent behavior. Names are not unique. |
| **C. An `account` name on the entry** | The author sets a short name such as `work`. The playground prefills it from the connection name. | One new optional field. The name is stable, unique inside the agent, and the same word the author uses in the agent's instructions. |

**Choice: C.** The author writes "send replies from the work account" in the instructions,
and the model passes `account: "work"`. A rename of the connection in settings does not
change what the agent does.

Rules for `account`:

- Pattern `^[a-z0-9][a-z0-9_-]{0,31}$`.
- Optional when the integration has one entry. Required on every entry of an integration
  that has two or more entries.
- Unique among the entries of one integration.
- Two entries of one integration SHALL NOT point at the same connection slug.
- An integration has at most one entry with `connection.account_source: "user"`. Two such
  entries resolve to the same connection of the run person.

`account` sits at the top level of the entry, beside `connection` and `policy`. It names the
entry, not the project connection, so it does not go inside `connection`.

### 3. What happens when the model leaves out the account

| Option | How it works | Trade-off |
| --- | --- | --- |
| **A. Refuse and list the accounts** | The runner answers "gmail on this agent needs an account: personal, work. Pass `account`." | The model retries once with an account. It never acts on the wrong mailbox. |
| B. Use a default account | The author marks one entry as the default. | Fewer retries. A send from the wrong mailbox is silent, and the author needs one more setting. |

**Choice: A.** A wrong-account send is hard to undo, and the retry costs one tool call. The
refusal is plain text through `RelayRefusal`, like every other `run_tool` refusal today
(`services/runner/src/tools/relay.ts:474-478`).

An unknown account (`account: "sales"`) gets a refusal that names the account as not
configured and lists the configured account names.

The runner decides by whether the entries are named, not by how many reach it. When the
entries of an integration carry `account`, `run_tool` requires `account`, even if only one
entry is left. The SDK drops entries whose connection is unavailable
(`omit_unavailable`, `sdks/python/agenta/sdk/agents/platform/gateway.py:258`, `:514`), so a
count rule would turn the remaining account into a silent default. Only a single entry
without `account` runs without the argument, as today. An `account` passed for an
integration whose entries carry no `account` is refused as unknown, so the argument never
promises a selection that did not happen.

The missing-account and unknown-account refusals are the one kind of `run_tool` refusal the
model may correct by changing an argument. The prompt says this for agents with account
names, and keeps the rule that a permission refusal is final.

### 4. Wire shape of the resolved policy

| Option | How it works | Trade-off |
| --- | --- | --- |
| A. New map `accounts` keyed by `<integration>:<account>` | Replace `integrations`. | Clean shape. Every payload changes, and an old runner reads none of it. |
| **B. Keep `integrations`, add a key form for accounts** | A single-account integration keeps key `gmail`. An account entry uses key `gmail:work` and carries `integration: "gmail"` and `account: "work"`. | Today's payload stays byte-identical. An old runner that gets an account entry finds no `gmail` key and refuses, which fails closed. |
| C. Nest `accounts` inside the integration entry | `integrations.gmail.accounts.work`. | Today's payload stays the same. An old runner ignores `accounts` and uses the top-level `connection`, which can run a tool on the wrong mailbox. |

**Choice: B.** The runner and the agent service do not always ship at the same version, so
the shape must fail closed on a mismatch. Option B does, and option C does not.

With option B the map key is no longer always an integration name. The rule:

- The key is an opaque policy key. Never split it on `:`.
- An entry's integration is its `integration` field when present, else its key.
- One runner helper (`policyEntryIntegration`) applies this rule once, in
  `normalizeGatewayPolicy`, which stores the result on each normalized entry. Every reader uses
  that stored value: `planGatewayRun`, the scoped search lookup and its refusal text, the
  unscoped search `toolkit_versions` map (keyed by integration, one pin per integration), and
  `connected_integrations`.
- The run-error suggestion filter (`sanitizeGatewayRunError`) looks up the selected entry by
  its policy key, which the run plan carries, so it reads the tool table of that account.

The map keeps the name `integrations`, because it is shipped wire.

### 5. Search results

The API searches by integration and needs no change. The catalog and the pinned toolkit
version are the same for every account of an integration, because both come from the
integration (`api/oss/src/core/tools/service.py:650-658`).

The runner keeps a hit when at least one account of its integration allows or asks for the
tool. For an integration whose entries carry `account`, it adds `accounts` to the hit: the
sorted names of the accounts where the tool is `allow` or `ask`. `accounts` holds names only,
never a permission value. A hit of an integration without `account` keeps today's shape.

`connected_integrations` stays a sorted list of plain integration names, one per integration,
so every value is one the model can pass as `integration`. The account names reach the model
through the prompt section ("gmail (personal, work)") and through `accounts` on hits.

### 6. Change-set key

An entry without `account` keeps `gateway_connection:<provider>:<integration>`. An entry with
`account` gets `gateway_connection:<provider>:<integration>:<account>`. Saved agents and the
builder's existing keys stay valid. The key uses the account and not the slug, so the author
can point an account at a different connection with `replace_item`.

Adding `account` to an existing entry changes its key, and `replace_item` refuses a key change
(`ITEM_RENAME_NOT_ALLOWED`). To add a second account, the builder removes the existing entry
and adds both entries with `account`, in one change set.

A new entry with `account` beside an existing entry without `account` has a different key, so
the key check alone would accept it and the run would then fail at parse time. The commit
gate (`_validate_persisted_shape` in `core/workflows/service.py`) therefore runs the SDK's list
rules (`coerce_tool_configs`) on the finished `gateway_connection` entries. It refuses with
`FINAL_VALIDATION_FAILED` an entry without `account` beside another entry of its integration,
a duplicate account, a duplicate connection, a second `user` entry, and an `account` that does
not match the pattern. The SDK message tells the builder to remove the entry and add it again
with `account`. The rules stay in one place, the SDK. The gate checks every
`gateway_connection` entry, not only the ones the change touched, so a stored entry the SDK
refuses also fails an unrelated edit; that entry already fails the run. A second entry without
`account` gets the key of the first and fails with `ITEM_ALREADY_EXISTS`; its hint says to
remove the entry and add one entry per account, not to replace it.

The frontend commit-diff identity (`commitDiff/identity.ts`) uses the change-set key string,
so the two layers name an entry the same way.

### 7. Approval card and logs

The display string on the approval card and in logs becomes `gmail (work).SEND_EMAIL` for an
account entry and stays `gmail.SEND_EMAIL` otherwise.

The approval identity needs no change. `approvedCallKey` already hashes the tool name and the
full `run_tool` arguments (`gateway-policy.ts:463-470`), and `account` is one of those
arguments, so an approval for `work` never covers `personal`.

The search-rank key stays `<integration>.<tool>`, because a hit is per integration. The rank
lookup reads it from the plan, not from the display string (`relay.ts:485`).

## Risks / Trade-offs

- [The first `account` on an agent changes its `run_tool` schema and evicts its warm
  session] → Accept it. The author changed the config, and agents without accounts keep
  today's schema.
- [A runner older than the SDK gets an account entry] → It finds no `gmail` key and refuses
  with "not connected", which fails closed. Release the runner first, as the release order
  already allows.
- [The model picks the wrong account when the instructions do not say which to use] → The
  prompt lists the account names. The author writes the rule in the instructions. A write
  tool set to `ask` shows the account on the approval card.
- [Two accounts with different permissions confuse search] → Search lists only the accounts
  that may run each tool, so the model does not try a denied account.

## Open questions (product)

- May one integration mix a project entry and a `user` entry (for example `team` on the
  shared mailbox and `mine` on each person's own)? The validation rules allow it. A `user`
  entry has no connection name, so the playground has nothing to prefill `account` from.

## Migration

No data migration. Saved entries have no `account` and keep working. The playground adds
`account` to both entries the first time an author adds a second account of one integration.
Release order: runner, then SDK and agent service, then the playground.
