# Several accounts of one integration on one agent

## Why

A project can hold several connections for one integration, for example a work Gmail and a
personal Gmail. The settings Tools table already lists them as separate rows. One agent can use
only one of them. When an author adds the second Gmail connection to an agent, the playground
replaces the first one, the SDK refuses a hand-written second entry, and the builder agent is
told that "one entry per integration is the limit".

The limit was a deliberate version 1 scope cut in the Composio tools rework
(`docs/design/composio-tools-rework/context.md:92`, `runtime-tools.md:36-48`). That design
noted that several accounts per integration "requires a model-facing account-selection
contract and is deferred". This change defines that contract.

## What Changes

- An agent's `tools` list accepts several `gateway_connection` entries for one integration.
  Each entry points at a different project connection and has its own permission policy.
- When an integration has two or more entries, each entry carries an `account` name, for
  example `work` or `personal`. The author chooses the name. It is the word the model and
  the agent's instructions use for that account.
- The `run_tool` runtime tool gets an optional `account` argument on agents that use account
  names. The model must pass it for an integration whose entries carry `account`. When the model
  leaves it out, the runner refuses the call and lists the account names.
- `search_tools` keeps its input. Its results for such an integration list the accounts that
  may run each tool. The system prompt section "Connected integrations" lists the account
  names.
- The resolved gateway policy that the SDK sends to the runner holds one entry per account.
- The change-set key of an entry with an `account` becomes
  `gateway_connection:<provider>:<integration>:<account>`. An entry without an `account`
  keeps today's key.
- The playground tool list shows one row per account, and the add drawer can add a second
  account of an integration that is already on the agent.
- An agent with one connection per integration keeps working with no change. Its saved
  entries, its change-set keys, its run payload (resolved policy and tool schemas) and its
  prompt stay the same.

## Capabilities

### New Capabilities

- `gateway-multi-account`: one agent uses several connections of one integration, and the
  model selects the account by name.

### Modified Capabilities

None in `openspec/specs/`. The gateway connection contracts live in
`docs/design/composio-tools-rework/contracts.md` and `runtime-tools.md`, which this change
updates.

## Impact

- SDK: `agents/tools/models.py` (entry field), `agents/tools/compat.py` (duplicate rule),
  `agents/platform/gateway.py` (resolver keying, derived tool schemas),
  `agents/platform_instructions.py` (prompt section), `agents/wire_models.py`,
  `agents/adapters/agenta_builtins.py` and `agents/platform/op_catalog.py` (builder text).
- Runner: `src/tools/gateway-policy.ts` (policy intake, run and search planning, refusals),
  `src/tools/relay.ts` (display and rank key), `src/protocol.ts`.
- API: `core/workflows/change_set.py` (change-set key). The resolve and call routes already
  resolve any slug and need no change.
- Frontend: `web/packages/agenta-entity-ui` tool list, add drawer and identity helpers,
  and `web/packages/agenta-entities/src/workflow/commitDiff/identity.ts`.
- Wire: `gatewayPolicy` gains two optional fields per entry. The golden fixture
  `run_request.gateway_connection.json` gets a multi-account sibling.
- Out of scope: automations and triggers, which still show one connection per integration
  (`web/packages/agenta-automation-ui/src/pickers/connectedApps.ts:11-40`).
