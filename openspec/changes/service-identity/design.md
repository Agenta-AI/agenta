# Design: personal API keys and service accounts (M6a)

## Context

Shared names and rules: CONTRACT.md sections 3, 6, 7 and 12. Full code notes with line numbers: `~/agenta-build-service-identity/research/current-code.md` (local run folder). Paths below are relative to `api/` unless they start with `web/`.

Today, in the order a user meets it:

| Today | Evidence |
| --- | --- |
| `/m` settings has one "API keys" tab per project. It lists only the keys the signed-in user created there. Nobody else, an admin included, sees them. | `oss/src/services/api_key_service.py:200-224`; `web/packages/agenta-settings-ui/src/ApiKeysPage.tsx:28-46` |
| A key has no name, no role and no owner other than its creator. "Generate key" and "Delete key" need `edit_api_keys` (developer, member, admin, owner). | `oss/src/models/db_models.py:254-283`; `oss/src/core/access/permissions/types.py:266-271` |
| A key request runs as the creator: `user_id = created_by_id`, principal `(api_key, key id)`, and the creator's current role in the key's project. | `oss/src/middlewares/auth.py:1414`, `:1434`, `:1452-1465`; `oss/src/core/access/service.py:462-511` |
| A key cannot read its creator's private agents or chats. | `oss/src/core/sharing/service.py:569-590`, `:1641-1645` (`human_id`) |
| What a key creates has no owner and the whole project sees it. A key request has origin `api` and no sender. | `oss/src/middlewares/auth.py:640-647`; `oss/src/core/sharing/service.py:129-131`, `:1648-1661` |
| A key is refused on every organization-scoped action, because only a browser session passes. | `oss/src/core/access/organizations.py:61-75` |
| A schedule, subscription or evaluation run made with a key stores `(api_key, K)`. Deleting the key makes the principal inactive and pauses the work. | `oss/src/dbs/postgres/triggers/dbas.py:41-71`; `oss/src/tasks/asyncio/triggers/dispatcher.py:467-478`, `:566-596` |
| Channel turns use the `installation` principal with the linked user's role, else the binding creator's. | `oss/src/tasks/asyncio/channels/inbox.py:317-400`; `oss/src/core/access/service.py:488-495` |
| A pod reads a principal kind it does not know as no principal, which pauses or refuses the work. Envelopes refuse unknown fields. | `oss/src/dbs/postgres/access/mappings.py:52-84`; `oss/src/core/access/dtos.py:57` |
| No code creates hidden keys any more. | `oss/src/services/api_key_service.py:55-67` (no caller passes `hidden=True`) |
| No service-account code or permission exists. | searched `api/oss/src`, `api/ee/src` |

## Goals / Non-Goals

Goals:

- A personal key is its user, as a browser session is, also for organization actions (owner decision, 2026-12-02).
- A team has keys that do not depend on one person, with a role the team chooses, that every member can see and owners and admins can revoke.
- Existing keys keep working with the same role after the deploy.
- One release, the fewest new concepts, and no rewrite of stored work.

Non-goals: see the proposal. In short: no scopes, no multi-project or grouped service accounts, no installation change, no `source` field, no rewrite of stored `api_key` references. Personal projects (M6b) add the rule that service accounts are not created in a personal project.

## Decisions

### 1. The principal of a personal key

| Option | What it means | Trade-off |
| --- | --- | --- |
| **A. `(human, user_id)`, the user as sender, the key id in `RunContext.origin_id`** | The request principal is the user. `credential_kind` stays `api_key`. | Every check that reads a human principal (private reads, grants, owner, run person) works with no change. Organization decisions still refuse it by credential kind. The key id stays in the run context for audit. |
| B. `(human, user_id)` plus a new `RunAuthority.source` | As D1 planned. | Adds a field to a frozen model that older pods refuse, so every stored envelope with it fails on an older pod. The only use of `source` was liveness (decision 7), which this design does not need. |
| C. Keep `(api_key, K)` and teach sharing that a personal key is its user | No principal change. | Every reader that tests `kind == human` needs a second branch. Easy to miss one and leak or hide items. |

Readers of `request.state.principal` and of `PrincipalKind.API_KEY`, with option A:

| Reader | After this change |
| --- | --- |
| `middlewares/auth.py:1397-1467` (key path, cached state) | Builds `(human, created_by_id)` for a personal key and `(service_account, S)` for a service key. New pods cache the state under a new namespace, so old and new pods never read each other's cached state during the deploy. |
| `middlewares/auth.py:617-648` `request_run_envelope` | A personal key gets the user as sender. A service key gets no sender. Both keep origin `api` and the key id. |
| `core/access/organizations.py:61-75`, `apis/fastapi/licenses/router.py:56`, `:186` | Unchanged. They test the credential kind, so every key is still refused. |
| `core/access/service.py:258-290` `check_request` | Unchanged. A key passes its authority, so it stays in its project. |
| `core/access/service.py:421-447`, `:462-511`, `:513-535` | Unchanged for humans. New branch for `service_account` (decision 4). |
| `core/sharing/service.py` `human_id`, `_is_human`, `_owner`, read scopes | Unchanged. A personal key is a human, so it reads private items and owns through its sender. |
| `apis/fastapi/sharing/utils.py:522-573` | Unchanged. |
| `core/account_choices/items.py:13-29` `run_person_id` | Unchanged. A personal key run has the user as run person, so it can use the user's personal accounts (M7), as a browser run does. |
| `apis/fastapi/channels/router.py:1764-1768` `_human_user_id` | Unchanged. A personal key may activate a binding of its user's private agent, as the browser can. |
| `apis/fastapi/triggers/router.py:125-150`, `apis/fastapi/evaluations/router.py:127-134` | Unchanged. They store the request principal: the human or the service account. |
| `apis/fastapi/sessions/router.py:1965-1966`, `:2126-2127` | Unchanged. `approved_by` names the human or the service account. |
| `core/access/principals.py:161-189` `approval_from_request` | Unchanged in behavior: every key may answer an approval in its project, as today. `_PERSON_CREDENTIAL_KINDS` is renamed `_ANSWERING_CREDENTIAL_KINDS`, because a service key is not a person. |
| `api/entrypoints/channel_adapters.py:26-52` | Decides with the key's principal (the user or the service account) instead of `(api_key, K)`. |
| `core/access/service.py:360`, `:403`; `core/accounts/service.py:1935`; `services/api_key_service.py:259` | Unchanged. They clear `(api_key, K)` records, which stored legacy references still read. |
| `dbs/postgres/access/dao.py:209-220`, `mappings.py:26-33` | The `api_key` record resolves through the key's owner (decision 6). New `service_account` record. |

### 2. How a personal key owns what it creates

| Option | Trade-off |
| --- | --- |
| **A. The personal key request carries the user as sender** | CONTRACT section 7 rule 1 already says a sender owns on origin `api`. No change in sharing code. Turns sent with the key show the user as sender, as in the browser. |
| B. Add `api` to `_HUMAN_OWNS_ORIGINS` | Also works, but changes a sharing rule, and turns would show no sender. |

### 3. Visibility when a personal-key request omits it

| Option | Trade-off |
| --- | --- |
| **A. Private, as in the browser** | No extra rule: `initial_policy` already makes an owned item private when the request names no visibility (`core/sharing/service.py:1356-1388`). A script's results are hidden from the team until shared. |
| B. Project-visible for requests with origin `api` | Matches what keys do today, so existing scripts that a user moves to a personal key keep sharing their results. Needs a special case in `initial_policy`. |

Decided by Mahmoud (2026-12-01): option A. The API keeps the visibility field on create requests (`private` or `project`), so a script can ask for a project-visible item; private is only the default.

### 4. The principal of a service key

| Option | Trade-off |
| --- | --- |
| **A. `(service_account, S)`, new `PrincipalKind.SERVICE_ACCOUNT`** | Work made with any key of the account belongs to the account, so key rotation does not stop it. Old pods cannot read the new kind during the rolling deploy (Migration). |
| B. Keep `(api_key, K)`; the key's record takes its role from its account | No new kind and no rollout effect. But stored work belongs to one key, so rotating a key pauses every schedule made with it. |

Resolver rule for `(service_account, S)`: active when the account is not deleted; a member of its own project only, with its stored role; organization from the project. No shortcut applies: it is never the organization owner. The principal record gains `role` (service accounts only), so a warm decision still costs one cache read. The role comes from that field, never from a membership read. The record's `acting_user_id` is the account id `S`, as `request.state.user_id` is (decision 5), so the run token names `S` as the run's acting user and a service-key run is not refused as having no principal.

### 5. `request.state.user_id` for a service key

| Option | Trade-off |
| --- | --- |
| **A. The service account id** | `created_by_id` on what it writes names the account. Legacy code that tests `user_id` against users or owners fails closed. Three handlers read the `users` row by `user_id` and must answer cleanly: `routers/user_profile.py:48`, `routers/organization_router.py:369`, `ee/src/apis/fastapi/billing/router.py:916`. The middleware reads the creator's email (`auth.py:1415`); a service key has none. |
| B. The key creator's id | No handler change. But a service key with a viewer role made by an owner would pass every legacy check that tests `user_id` for the owner. A privilege leak. |

`/m` shows the account's name where it shows who created an item, through one resolver (Naming, task 6.4).

### 6. Stored `api_key` references

| Option | Trade-off |
| --- | --- |
| **A. Keep them; resolve through the key** | The record of `(api_key, K)` reads the key: a service key acts as its account (role, active while the key and the account exist); a key with no account acts as its creator, as today. No stored row changes. Old and new pods both read every stored row during the deploy. `api_key` stays in the enum as a read-only kind. |
| B. Rewrite every stored reference to the new principal | Old pods would read the rewritten rows as no principal and pause every converted schedule during the deploy. Safe only with two or three releases (D1's plan). |

New code never writes `api_key` as a principal. A later cleanup may rewrite old rows and remove the kind.

### 7. Does deleting a key stop the work it made?

| Option | Trade-off |
| --- | --- |
| **A. No. New work runs as its principal (the user or the account). Deleting the account, or the user losing access, stops it.** | As in the browser: signing out does not stop a schedule. No new field or column. Work stored before the deploy still stops when its key is deleted, because it stores the key (decision 6). |
| B. Yes. Store the key as the work's source and check it before every run | Revoking a leaked key also stops what it set up. Needs `RunAuthority.source` and source columns on schedules, subscriptions and evaluation runs, and makes rotation pause work. |

Decided by Mahmoud (2026-12-01): option A.

### 8. How a key's kind is chosen

| Option | Trade-off |
| --- | --- |
| **A. By route: `/keys/` makes personal keys only; `/service-accounts/{service_account_id}/keys/` makes service keys only** | No new field on the old route; the generated client keeps its shape. A service key cannot call `/keys/` (it is no person), and gets 403. |
| B. A `kind` field on `POST /keys/` | One route, but it mixes two permissions and two owners in one request. |

The `/keys/` list and delete add `service_account_id IS NULL` (personal and legacy keys), so a user cannot see or delete a service key through them (today delete matches only `created_by_id` and prefix, `services/api_key_service.py:242-248`).

### 9. Who manages service accounts

| Option | Trade-off |
| --- | --- |
| **A. New permissions `VIEW_SERVICE_ACCOUNTS` (every default role) and `EDIT_SERVICE_ACCOUNTS` (owner and admin by default)** | The same `view_` and `edit_` pair as every other item kind in the catalog (`view_api_keys`, `edit_api_keys`). EE custom roles do not get them until an admin adds them. A service key never manages accounts, also with an admin role, so a leaked service key cannot make more keys or raise its role. A personal key may, because it is its user. |
| B. Reuse `MODIFY_USER_ROLES` | No new permission, but mixes members and machines. |
| C. Reuse `EDIT_API_KEYS` | Every default role holds it (Q4), so a viewer could make a service account with a role above their own. |

Decided by Mahmoud (2026-12-01): every member sees the list, read only. `VIEW_SERVICE_ACCOUNTS` is in every default role; `EDIT_SERVICE_ACCOUNTS` stays with owner and admin. A reader sees names, roles, key counts and key prefixes (prefixes through the key list route), never a key secret (secrets are shown once, at creation). Every member then sees a service account's name where `/m` shows who created an item.

### 10. Which roles a service account may have

| Option | Trade-off |
| --- | --- |
| **A. The roles the member invite offers on the plan (`fetchOfferedRoles`), never `owner`** | Same list as for people. Owner powers stay with a person. On plans without roles, that is admin and member. |
| B. Any catalog role, owner included | A machine could delete the project or change billing. |
| C. A fixed small list | Another list to keep in step with the catalog. |

The default in the create form is the plan's floor role (the role of an invite that names none).

### 11. Installations

| Option | Trade-off |
| --- | --- |
| **A. No change in this change** | Channel turns keep `(installation, binding)` and today's role. Nothing in this change needs the `installation` kind gone: the doors (M6d) admit only origin `web`, which no key or channel turn has. |
| B. Give each channel connection a service account (D1's plan) | A second migration, a new column, and a principal whose stored role grants nothing. No user-visible gain now. |

Giving connections a service account stays a possible later step, if a later change needs installations to have a role of their own.

### 12. Hidden keys

| Option | Trade-off |
| --- | --- |
| **A. Same as every other key: they become service keys and show in the account's key list** | One rule. Nothing that may still use one breaks. An admin can see and delete them. |
| B. Delete them | No code makes them; but an unknown old deployment may still use one. |
| C. Make them personal keys (D1's plan) | Against owner decision 2: nobody gets a personal key from the migration. |

### 13. Data model

| Option | Trade-off |
| --- | --- |
| **A. Table `service_accounts`; nullable `api_keys.service_account_id`; `api_keys.is_personal`** | A key with an account is a service key; a key that new code marked `is_personal` is a personal key; a key with neither is a legacy key, which acts as its creator as before. The flag is needed because old pods keep creating keys during the rolling deploy: without it such a key would read as personal (review round 1, decided 2026-12-01: fail closed). Accounts stay out of `users`, member lists and seat counts. |
| B. `api_keys.principal_kind` and `principal_id` | Two columns that can disagree with each other. |
| C. A service account as a `users` row | It would show in member lists and count as a seat. |

A service account has no `slug`, `flags`, `tags` or `meta`. Callers address it by the id that the create response returns, and nothing reads the other fields. A later change can add a slug without a data rewrite.

### 14. Release plan

| Option | Trade-off |
| --- | --- |
| **A. One release** | Expansion revision, then the conversion revision, in the same pre-upgrade hook. Possible because stored rows are not rewritten (decision 6). |
| B. Three releases (D1's plan) | Needed only to rewrite stored references safely. |

### 15. `/m` behavior (a design agent draws it)

- The "API keys" tab keeps its place and table. Its title becomes "Personal API keys" and its description says a personal key acts as you. Its empty state says that keys made before the update moved to service accounts.
- A new tab "Service accounts" in the Project scope, next to the keys tab. Shown to holders of `VIEW_SERVICE_ACCOUNTS`. The create, edit and delete controls need `EDIT_SERVICE_ACCOUNTS`.
- The list shows each account's name, role and number of keys, newest first. Empty state with a "Create service account" button.
- Create: a dialog with a name (required) and a role picker (decision 10). After create, the account opens.
- An account shows its name, its role (a role picker, applied at once, as on the members tab), and the same key table as the personal tab with "Generate key", the shown-once dialog, and "Delete key".
- "Delete service account" asks first and says how many keys stop working.
- Errors reuse the keys tab's patterns. No technical text in the UI.

### Interface fields

Fields this change adds, by role (the `design-interfaces` skill):

| Field | What it is | Owner | Changes | Role |
| --- | --- | --- | --- | --- |
| `service_account.id` | account id, also the principal id | platform | never | identity |
| `project_id` | the account's project | request scope, never the body | never | routing (tenant scope) |
| `service_account.name` | label people read | managing user | rarely | metadata |
| `service_account.description` | optional note | managing user | rarely | metadata |
| `service_account.role` | what the account may do | managing user | rarely | policy |
| `service_account.key_count` | number of live keys of the account | platform | per key write | metadata (display only) |
| `created_at`, `created_by_id`, `updated_*`, `deleted_*` | lifecycle | platform | per write | metadata |
| `api_key.service_account_id` | the account a key acts as; null for a personal key | platform at create | never | identity (owner of the credential) |
| `api_key.is_personal` | the key is a personal key (made by `POST /keys/` in this release) | platform at create | never | identity (internal, not in any response) |
| key create response `value` | the raw key, returned once | platform | once | credentials, named as in the admin accounts API (`core/accounts/dtos.py:271-273`) |
| key items `id`, `prefix`, `created_at`, `expires_at` | key address and display | platform | per use | metadata; `expires_at` as in `PrincipalRecord` and the admin accounts API. The `/m` key table maps the legacy `expiration_date` of `GET /keys/` in one adapter in `@agenta/settings`. |
| `PrincipalKind.SERVICE_ACCOUNT` | principal kind | platform | never | protocol context (stored in envelopes and claims) |
| `PrincipalRecord.role` | the account's role, cached | platform | on edit | policy (cache only) |

Routes, under the standard shapes (`api/AGENTS.md`): `POST /service-accounts/` (body `{service_account: {name, description?, role}}`), `POST /service-accounts/query`, `GET /service-accounts/{service_account_id}`, `PUT /service-accounts/{service_account_id}`, `DELETE /service-accounts/{service_account_id}`, `POST /service-accounts/{service_account_id}/keys/` (response `{api_key: {...}, value}`), `GET /service-accounts/{service_account_id}/keys/`, `DELETE /service-accounts/{service_account_id}/keys/{key_id}`. Responses carry `count` with `service_account` or `service_accounts`; the key list carries `count` with `api_keys`.

### Naming

- **Actor ids in shipped `user` fields.** `request.state.user_id`, `PrincipalRecord.acting_user_id`, the run token's user, `RunApproval.user_id`, and the `created_by_id`, `updated_by_id` and `deleted_by_id` that a service key writes, hold an actor id: a user id or a service account id. These are shipped names, and this change keeps them (decision 5). New code that means "a person" reads the principal kind, not `user_id`. In `/m`, one resolver in `@agenta/entities` turns an actor id into a display name: a member's name, else a service account's name, else the existing fallback for an unknown author (task 6.4).
- **`api_key` as a principal kind.** `PrincipalKind.API_KEY` is a read-only kind for references stored before this change. To know that a request used a key, new code reads `credential_kind = api_key`, never the principal kind.
- **`view_api_keys` and `edit_api_keys`.** These shipped permissions now cover the caller's own personal keys only. Service keys are under `VIEW_SERVICE_ACCOUNTS` and `EDIT_SERVICE_ACCOUNTS`. Where a role editor shows these permissions, their labels are "View personal API keys" and "Manage personal API keys". Decided by Mahmoud (2026-12-01): every default role holds both (they move from the developer defaults to the viewer defaults, `core/access/permissions/types.py:201-310`), and they stay their own permissions, so an EE custom role can leave them out and stop its members from creating personal keys. The names do not change, because custom roles already store them.
- **"Owner".** In this change, "owner" is the role `owner` or the sharing owner of an item. The principal that a key acts as is "the key's principal", never its owner.
- **"Account".** A service account is not a `core/accounts` account (the platform accounts of users) and not an M7 personal account. Its domain folder is `service_accounts`. In docs, the Vertex AI credential is always written "Google Cloud service account".

### Implementation notes (code on `release/v0.132.1`)

The design was written against main `29b9e6f994`. The build on `release/v0.132.1` found these differences and added these details:

- `apis/fastapi/shared/personal.py` `signed_in_person` (the person's own accounts and approval choices) tested only for a human principal with no envelope. A personal key has a human principal, so the check now also needs `credential_kind = bearer_session`, as its docstring already said ("No role, admin, API key or run credential reaches a person's accounts").
- The middleware cached a key's state by the raw token. The principal of a personal key (the user) and of a service key (the account) stays active after a key delete, so the cached state was the only thing left to revoke. It is now cached under the key's stored hash (`core/access/api_keys.py`, namespace `verify_api_key`), and every key delete (the `/keys/` route, the admin accounts route, the service-account routes) clears it. The cached state also carries `expires_at`, checked on a cache hit.
- `PrincipalRecord` gains `organization_id` next to `role` (service accounts only), so a service account's decision reads no project row. Records are cached under a new namespace (`principal_record`), because old pods refuse the new fields; invalidation also clears the previous namespace.
- `DELETE /keys/{key_prefix}` answered 500 for an unknown prefix (the route caught `KeyError`, the service raised `NoResultFound`). It now answers 404.
- Readers that test `kind == human` and were not in the table: `core/tools/gate.py` (builder approval choices), `core/tools/session_writes.py` (private copies), `core/sharing/admission.py`. They need no change: a personal key is its user there, as a browser session is.
- `ee/src/apis/fastapi/billing/router.py` reads the organization owner's `users` row, not the caller's, on this base (task 3.4).
- The service-account routes refuse a run credential too, not only a service key: an agent run never manages keys.

## Edge cases

| Case | Behavior |
| --- | --- |
| A user with a personal key is removed from the project | The key is refused (`not_member`), as today. Added back, it works again. |
| A user with a personal key deletes their account | The key is refused (no `users` row), as today. |
| The creator of a service key leaves the organization | The key keeps working with the account's role. `created_by_id` on the key is audit only. |
| A service account is deleted | Its keys are deleted in the same transaction. Work it stored is refused at the next check (`principal_inactive`) and schedules pause. |
| A schedule is made with a personal key | It stores `(human, user)`. It runs as the user, and its sessions are owned by the user (CONTRACT section 7 rule 3), as if made in the browser. Deleting the key does not stop it (decision 7). |
| A schedule is made with a service key | It stores `(service_account, S)`. Its sessions have no owner and the project sees them. |
| A schedule made with a key before the deploy | It keeps `(api_key, K)`. After conversion it runs with the account's role. Deleting K pauses it, as today. |
| A personal key calls an organization route | Allowed as for the user signed in, with the user's organization role (owner decision, 2026-12-02). A run credential exchanged from it is refused. |
| A service key calls `/keys/` or the service-account routes | Refused with 403. |
| The role of a service account is lowered | The next request uses the new role. The principal record cache is cleared on edit. |

## Risks / Trade-offs

- A leaked personal key exposes the user's private agents and chats and can use the user's personal accounts (M7). This is the cost of owner decision 1. Mitigation: the tab says so, and deleting the key stops it at its next request; in the two known cache failure cases (a failed Redis invalidation, or a read that refills the entry) within `AGENTA_CACHE_TTL` (300 seconds), as CONTRACT section 6 allows. During the rolling deploy a third case exists: a key deleted through an old pod (Migration).
- During the rolling deploy, an old pod reads a `service_account` principal as no principal. A schedule saved through a new pod with a service key and dispatched by an old pod pauses with `missing_principal`. A run credential minted by a new pod for a service account is refused by an old pod, and the run fails once. CONTRACT section 12 accepts this. The deploy checklist lists schedules paused with `missing_principal` since the deploy started, so they can be resumed.
- Old pods keep serving `POST /keys/` during the rolling deploy and do not know `is_personal`. A key they create is a legacy key: it acts as its creator, with no private reads and no ownership, exactly as keys did before this release. It never becomes personal. Its creator still lists and revokes it through `/keys/` (which shows personal and legacy keys). The next release runs the conversion again for these keys (task 5.4).
- The reverse direction: a service key made on a new pod and used on an old pod. Old pods ignore `service_account_id`, so a key whose `created_by_id` named a person would act as that person there. So a service key's `created_by_id` is its service account id (an actor id, see Naming): an old pod finds no user for it and refuses the key. Keys converted from existing keys keep their human `created_by_id`, so on an old pod they act as before (the power they had before this release). The service key item's `created_by_id` is therefore the account id; `/m` shows no per-key "Created by" (review round 2, decided 2026-12-01).
- Organization actions (invites and resends, member roles and removal, organization settings, transfer and delete, domains and SSO, billing, organization credentials, licenses) accept a person, with one predicate `is_person_request` (`core/access/principals.py`) used by `check_organization_write`, `decide_organization` and the license routes: a browser session of a human, or a personal key, which acts fully as its user, with the user's own organization role deciding as for the browser (owner decision, 2026-12-02, option B). A service key, a legacy key and every run credential, also one a personal key gets from `GET /access/permissions/check`, are refused, so no agent run acts on the organization. Paths that hand organization credential values to a sandbox keep their own rules (CONTRACT section 8).
- Channels (owner decision, 2026-12-02): a service key sets up connections, bindings and grants under the normal permission checks. A binding stores its creator; when that creator is a live service account, the binding's principal record carries the account's role and organization, and an unlinked sender's turn decides with that role. A linked sender keeps their own role. A deleted account gives the binding no role, so the creator id reads no membership and the turn is refused, as for a removed member. Editing or deleting the account clears the cached records of the bindings it created. Activating a binding of a private agent stays person-only (a service account owns no private agent).
- `created_by_id` holds service account ids from now on. It cannot be undone without a data rewrite.
- `api_key` stays in `PrincipalKind` as a read-only kind until a cleanup removes it.

## Migration

All schema in `core_oss`, three revisions in one release, all in the pre-upgrade hook:

1. Expansion (`oss000000071`, one transaction, safe to retry). Create `service_accounts` (`project_id`, `id`, `name`, `description`, `role`, lifecycle columns; primary key `(project_id, id)`, unique `id`). Add nullable `api_keys.service_account_id` with a foreign key `(project_id, service_account_id)` to `service_accounts (project_id, id)`, and `api_keys.is_personal` (NOT NULL, server default false). Every existing key becomes a legacy key.
2. Index (`oss000000072`): `ix_api_keys_service_account_id`, built concurrently in its own revision, so an interrupted build never leaves revision 1 half done.
3. Conversion (`oss000000073`), batched and idempotent. The account of a (project, creator) has a derived id, `uuid5` of a fixed namespace, the project id and the creator id, so a rerun (task 5.4) finds it even after a rename, a role change or an email change, and never brings back an account an admin deleted (that pair's new legacy keys are deleted instead). For each (project, creator) that has a legacy key: read the creator's role in the project with the membership rule that both editions use today (`MembershipPolicy.PROJECT_ROWS`: an organization row and a project row are both needed, and the project role counts). The preview script and the revision use the same query. With a role, move its keys to the pair's account "API keys of {email}", described "Made from old API keys" (created on the first run) (the creator's email, which is unique; the user id when the email is NULL. Decided 2026-12-01: usernames default to "agenta" on many installs, so a username would give many accounts the same name) with that role (`owner` becomes `admin`) and set `service_account_id` on every key of that pair, hidden keys included. With no role (not a member, no `users` row, or no creator), delete the keys. The revision logs one report line per project before it deletes anything: accounts created and reused, keys moved, keys deleted (prefix, creator, `updated_at`; nothing records a key's last use).

Before the release, run the same report read-only on a copy of production (`api/scripts/service_accounts_preview.py`) and let the owner review it.

Mixed versions:

| Pods | Behavior |
| --- | --- |
| Old pods, new schema | Ignore the new columns. A converted key still acts as its creator, as before, until new pods serve it. A key an old pod creates is a legacy key on new pods: it acts as its creator, as before. Deleted keys are refused by both, with one delay: a key deleted through an old pod clears only the old cache namespaces (`fetch_principal`, `verify_apikey_token`), so a new pod can keep using its cached key state and principal record until `AGENTA_CACHE_TTL` (300 seconds) ends. This is accepted for the rollout window, like the two cache failure cases in Risks; it ends when the old pods are gone. |
| Old pods, rows written by new pods | `(human, user)` reads fine. `(service_account, S)` reads as no principal: the work is refused or paused once (Risks). |
| New pods, rows written by old pods | `(api_key, K)` resolves through the key (decision 6). |
| Rollback to the previous release | Converted keys and keys made with `POST /keys/` act as their creators again. Service keys made with the service-account routes stop working: their `created_by_id` is the account id, which names no user. Service accounts are ignored; work stored with `(service_account, S)` pauses. Personal-key items stay owned and private. |

## Open questions

1. Decided (2026-12-01): visibility when a personal-key request names none is private; the request can name it (decision 3).
2. Decided (2026-12-01): every member sees the service accounts tab, read only; only owner and admin change it (decision 9).
3. Decided (2026-12-01): deleting a key does not stop the work it made (decision 7).
