# Design

## Decisions of the product owner

1. The project key goes into the vault, as a kind that an agent cannot read. No separate table.
2. Old connections are not migrated. They are swapped and show "Needs reconnect".
3. One shared key may read the tool catalog.
4. Each project key gets limits. The function limits come from a live check (decision 9).

5. Old connections stop at the first API start with the setting. There is no period in which both work. The operator picks a quiet moment.
6. Automations stop with their connection and are set up again after the reconnect. Events in between are not run.
7. The Composio project is made at the first use, a tool search included.
8. The limit by outbound address stays an optional setting. A hosted deployment uses it after a staging check.
9. A new project key gets only the functions that Agenta calls (`api_key_permissions` in the create call). A test at Composio showed that search, connect, reconnect, delete, tools, automations and MCP work with this list. A key keeps the limits it was made with, so a feature that needs another function also needs new keys for the existing projects.
10. The way back is to remove the setting and run the statement under "Way back". The old shared project is kept for a time after the switch.

## Where a call goes

`ComposioProjects.credentials(scope, ...)` is the only place that picks a key for a call with tenant data.

| Setting | Call on a stored connection | Any other tenant call | Catalog read |
|---|---|---|---|
| only `COMPOSIO_API_KEY` | the project the connection names, else the shared key | the organization's project when it has one, else the shared key | shared key |
| also `COMPOSIO_ORG_API_KEY` | the project the connection names; a connection that names none and has an account is refused | the organization's project, made on first use | shared key |

A connection names its project in `data.provider_project_id`. The check compares it with the project stored for the calling organization, and compares the Composio user id with the organization. A mismatch is refused before a request leaves, and is logged.

An app without sign-in has no account at Composio, so nothing has to be linked again. Its calls go to the organization's project.

## The vault row

- Kind `composio_project`, owner: the organization. The encrypted data holds the Composio project id and the key. No slug, so it takes no name in the organization's slug space.
- The row is encrypted like every other vault secret: with the organization's data key when data keys are on, and the command that moves stored secrets covers this kind. No cache and no process keeps the open key: each call reads it from the vault. The cache holds a webhook secret only encrypted. When the vault cannot decrypt the key, the call fails; it never uses the shared key instead.
- `PLATFORM_SECRET_KINDS` names the kinds that belong to the platform and not to a person. Four rules use it:
  1. The owner filter of the secrets DAO leaves these kinds out. Every read, list, update and delete of the DAO goes through that filter. The one raw statement (the effective set of a project) has the same condition.
  2. The mapping from a row to a secret DTO refuses these kinds. A new reader that forgets the filter gets an error, not a key.
  3. The create and update DTOs refuse these kinds, so no route can write one.
  4. The kind is always write-only and its fields are in the redaction map.
- Two DAO methods serve the platform: read the one row of an organization, and create it once. `VaultService` wraps both.
- Create runs under a transaction-level advisory lock for each organization, with a bounded wait, so two API processes never make two projects.
- A database error carries its statement parameters, so it is raised again without them.

Alternative: a separate table. It cannot be returned by a vault reader, but it adds a table, a mapping and a migration for one key. The owner chose the vault. Rules 1 and 2 together keep the fail-closed property.

## Making a project

`ComposioOrganizationClient` is the only holder of `COMPOSIO_ORG_API_KEY` and makes one call: create a project with its key, over HTTPS only and without following redirects. The project name is `agenta-<organization id>`. If the name is taken, the API refuses and logs an error for the operator. It never takes over an existing project, because another deployment may own it. The same happens when a creation was interrupted after Composio made the project: watch the API logs for "a Composio project with this name exists already", check that no other deployment owns the project, and then delete it at Composio.

## Swapping old connections

At API start, with the setting on, and again 1, 5 and 15 minutes later, one idempotent statement marks each Composio connection that has an account and names no project: `is_valid` becomes false and `needs_reconnect` becomes true. Every reader already refuses a connection that is not valid, so tools, automations and agent setup need no new rule. Calls on such a connection are also refused by `credentials`, so a connection made by an old process during a rolling update cannot use the wrong project.

The existing refresh action makes a new link in the organization's project and stores its id. When the sign-in completes, `needs_reconnect` is removed and each automation on the connection is set up again on the new account. That step is best effort: a failure is logged and does not undo the reconnect. Each stored trigger records the account it was made on, so the next save, start or refresh of the automation sees the difference and sets the trigger up. Until then, events of the old account are refused. Changes of one automation take turns. A change that waits too long is refused with "try again"; a stop is never refused.

The sign-in callback applies the same rule: an account in the shared project is marked and not made valid, for example when the sign-in began before the setting was on.

## Turning the setting on

1. Run the migration.
2. Deploy the version to the API and to every worker, with the setting off. Wait until no old process runs. An old worker does not accept an event of an organization address, and an old API cannot read the new kind.
3. Set `COMPOSIO_ORG_API_KEY` on the API. Finish this rollout within 15 minutes, so that the repeated mark also covers connections made by a process without the setting. If it takes longer, restart one API process at the end.
4. Check the API logs for "Marking shared provider connections for reconnect failed".

## Automation events

The webhook of an organization's project sends to `/triggers/composio/events/{organization_id}/`. Only the secret of that project verifies there. The worker accepts an event only from the address that the trigger's account sends to. With the setting on, the shared address accepts nothing.

## Way back

1. Remove `COMPOSIO_ORG_API_KEY` and restart every API process. A process that still has the setting would mark the connections again.
2. Run this statement on the core database. A second run changes nothing.

```sql
UPDATE gateway_connections
SET flags = (flags - 'needs_reconnect') || '{"is_valid": true}'::jsonb,
    updated_at = now()
WHERE provider_key = 'composio'
  AND flags @> '{"needs_reconnect": true}'::jsonb
  AND coalesce(data ->> 'connected_account_id', '') <> ''
  AND coalesce(data ->> 'provider_project_id', '') = '';
```

What it brings back:

- An organization that has its own project keeps using it, for new connections too. An organization without one uses the shared project. Connections that were linked again, and their automations, go on in the organization's project. They do not return to the shared one.
- A connection that is marked and names no project works again after the statement, while the shared project still holds the account and `COMPOSIO_API_KEY` still belongs to that project. Its automations then receive events again; events sent before that are not run.
- That statement cannot tell a connection that worked before the mark from one that was already invalid, so the second kind also shows "Connected" and fails at its first call.
- A connection whose owner started a reconnect and did not finish has lost the old account id. The statement leaves it out, and its owner connects again.

A code version without the new kind must not run on a database that holds rows of it.

## Not in this change

- Removal of the accounts that stay in the old shared project. The operator does it at Composio.
- Removal of an organization's Composio project when the organization is deleted.
- An orphan project (made at Composio, row not stored): the log names it, and an operator deletes it.
