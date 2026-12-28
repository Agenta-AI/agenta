# One Composio project for each organization

Status: decided by the product owner. This change replaces an earlier draft that kept the project keys in their own table.

## Why

A deployment uses one Composio project and one Composio key for all of its organizations. The API is the only thing that keeps the connected accounts of one organization apart from the accounts of another. Composio has a unit of separation for this: a project. A project key reaches only the accounts, triggers and webhooks of its own project. With one project for each organization, Composio applies the separation too, and each key has a small reach.

## What Changes

- A new optional setting, `COMPOSIO_ORG_API_KEY`. When it is set, each Agenta organization gets its own Composio project. The API makes the project on first use. Without the setting nothing changes: every call uses the one key in `COMPOSIO_API_KEY`.
- The key of each project is stored in the vault, as a new secret kind `composio_project`. No vault route, no agent run and no list of secrets ever returns a row of this kind. Only one named method of the vault reads it.
- `COMPOSIO_API_KEY` stays required. With `COMPOSIO_ORG_API_KEY` set it reads the public catalog of apps, actions and events only, so it can belong to a Composio project with no accounts.
- Each call that touches an account, a Composio user or a trigger first passes one check of its organization.
- Existing connections are swapped, not moved. Composio cannot move an account between projects. When the setting is on, a connection made in the shared project is marked and the app shows "Needs reconnect". The owner uses the existing reconnect action once.
- When a connection is linked again, its automations are set up again on the new account.
- A project key can use only the Composio functions that Agenta calls.
- An optional setting, `COMPOSIO_PROJECT_KEY_ALLOWED_IPS`, limits new project keys to the outbound addresses of the deployment.

## Capabilities

### New Capabilities

- `composio-organization-projects`: where a Composio call goes, how the project key is stored, and what happens to connections of the shared project.

### Modified Capabilities

- None.

## Impact

- API: `core/gateway` (scope, Composio projects, connections), `core/tools`, `core/triggers`, `core/gateways/mcps`, `core/secrets`, `dbs/postgres/secrets`, the trigger worker, `utils/env.py`.
- Database: one new value on the `secretkind_enum` type. No new table.
- Web: one new status text, "Needs reconnect", in every language.
- Operators who turn the setting on: people reconnect each app once. Tell them before.
