# Proposal: personal API keys and service accounts (M6a)

## Why

Every API key acts as the person who created it, with that person's current role. Yet the key cannot read that person's private agents and chats, and what it creates has no owner. So a developer who scripts against Agenta gets a weaker copy of themselves. A team that runs CI gets a key that stops working when its creator leaves, and that changes power when its creator's role changes. Nobody but the creator can see or revoke it.

This change splits keys in two. A personal key is the user, exactly like a browser session. A service key belongs to a service account: a named, non-human member of one project with its own role, managed by owners and admins.

This change was delivery D1 of `personal-project-and-doors`. It is now its own change, and it replaces D1 there. CONTRACT.md wins where the two disagree; this change updates CONTRACT.md sections 3, 4, 6, 7 and 14 (version 7).

## What Changes

- **Personal keys act fully as their user** (owner decision 1, 2026-12-01). The request principal is `(human, user_id)`, the request carries the user as sender, and the key id stays in the run context (`origin = api`, `origin_id` = key id). The key gets the user's current role in its project, sees the user's private agents and chats, and the user owns what it creates. Organization-scoped decisions still refuse it (owner decision 3).
- **Service accounts.** A new `service_account` principal: a non-human member of exactly one project, with a name and one role from the role catalog, never `owner`. It is not a user: it is not in member lists and takes no seat. A service key acts as its service account. Creating, editing and deleting service accounts and their keys needs the new permissions `VIEW_SERVICE_ACCOUNTS` (to list and read) and `EDIT_SERVICE_ACCOUNTS` (to change), `VIEW_SERVICE_ACCOUNTS` for every role and `EDIT_SERVICE_ACCOUNTS` for owner and admin by default.
- **Kind chosen by route.** The existing `/keys/` routes make, list and delete personal keys only. Service keys are made only under `/service-accounts/{service_account_id}/keys/`.
- **One-time conversion** (owner decision 2). Every existing key becomes a service key of a service account made per (project, key creator), with the creator's project role at migration time, under today's membership rule in both editions (`owner` becomes `admin`). Keys whose creator has no access are deleted and listed in the migration report. Nobody gets a personal key from the migration.
- **Stored work is not rewritten.** Schedules, subscriptions, evaluation runs, queued work and turns that store `(api_key, K)` keep it. The resolver reads such a reference through the key: a service key acts as its service account, a personal key as its user. New work never stores `api_key`.
- **Installations do not change.** Channel turns keep the `installation` principal and today's role. Giving each channel connection a service account is a later, separate step.
- **`/m`.** The API keys tab becomes the personal keys tab. A new "Service accounts" tab in project settings lists, creates and deletes service accounts, changes their role, and manages their keys.
- **One release.** Schema expansion and the conversion run in the pre-upgrade hook of the same deploy. Known effect during the rolling deploy: a few items written by new pods with a `service_account` principal can be paused or refused by old pods once.

## Capabilities

### New Capabilities

- `service-accounts`: the service account principal, its membership rule, its management routes and permission, its keys, and the one-time conversion of existing keys.
- `api-keys`: what a personal key is, how a key's kind is chosen, and how stored `api_key` references resolve.

### Modified Capabilities

None. The sharing rules live in CONTRACT.md section 7, which this change updates.

## Impact

- API: `core/access` (principal kind, records, eligibility), `dbs/postgres/access`, `middlewares/auth.py`, `services/api_key_service.py` and `routers/api_key_router.py` (filter to personal keys), new domain `service_accounts` (router, core, DAO), `entrypoints/channel_adapters.py`, the permission catalog. Schema in `core_oss`: table `service_accounts`, column `api_keys.service_account_id`.
- Web: `@agenta/settings` and `@agenta/settings-ui` (personal keys copy, a service accounts tab), `web/mobile/src/features/settings`, Fern client regeneration, i18n strings in the seven languages.
- Docs: CONTRACT.md version 7; the API keys docs page explains personal keys and service accounts.
- Tests: M3 tests that assert "an API key never owns" now split into a service key (never owns) and a personal key (owns).

## Non-goals

- API key scopes, key names, multi-project service accounts, service-account groups, organization-level service accounts (CONTRACT.md section 13).
- A service account for channel connections, and retiring the `installation` principal kind.
- Rewriting stored `api_key` references and removing the `api_key` kind. A later cleanup can do it once nothing old remains.
- A `source` field on `RunAuthority`. The key id stays in `RunContext.origin_id`.
- Personal projects (M6b). Its change adds the rule that service accounts are not created in a personal project.
