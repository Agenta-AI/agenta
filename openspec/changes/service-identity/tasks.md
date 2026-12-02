# Tasks

Prerequisites (CONTRACT.md section 14): M2 is live. Nothing else. One release. Parentheses name the spec requirement. Sections 2, 4 and 5 can start in parallel once section 1 is merged in the branch; section 3 needs section 2.

## 1. Schema and types

- [x] 1.1 Revisions in `core_oss`: table `service_accounts`, nullable `api_keys.service_account_id` with the composite foreign key, `api_keys.is_personal` (server default false) in one transaction; the index in its own revision. Run `api/scripts/migration_gate.py`. (Service account principal)
- [x] 1.2 `PrincipalKind.SERVICE_ACCOUNT`; `PrincipalRecord.role` (service accounts only); comments that `api_key` is a read-only kind. Add `service_account_id` to the legacy `APIKeyDB` model. (Service account principal; Stored key references resolve through the key)
- [x] 1.3 Permissions `VIEW_SERVICE_ACCOUNTS` and `EDIT_SERVICE_ACCOUNTS` in the catalog: `VIEW_SERVICE_ACCOUNTS` in every default role, `EDIT_SERVICE_ACCOUNTS` in owner and admin defaults. Move `VIEW_API_KEYS` and `EDIT_API_KEYS` from the developer defaults to the viewer defaults, so every default role can create personal keys and a custom role can still leave them out. Change the Developer role description to "Can deploy, export, and manage environments." (personal API keys are in every role). (Service account management)

## 2. Access resolution

- [x] 2.1 `PrincipalsDAO`: record for `service_account` (active when not deleted, project, role); the `api_key` record resolves through the key's account when it has one. Cache keys and invalidation on account edit and delete, and in `read_scope_principals` / `invalidate_scope`. (Service account principal; Stored key references resolve through the key)
- [x] 2.2 `AccessService._eligibility`, `_role_user_hint`, `acting_user_id`: a service account is a member of its own project with its stored role, with no membership read and no shortcut; `acting_user_id` gives the account id (the run token's user). Capability check from a role without a user. (Service account principal; Service account roles)
- [x] 2.3 Unit tests: own role, other project, deleted account, role change after cache clear, old `(api_key, K)` reference of a converted key, of a personal key, and of a deleted key. (Service account principal; Stored key references resolve through the key)

## 3. Key authentication

- [x] 3.1 `middlewares/auth.py` key path: personal key gives `(human, created_by_id)`; service key gives `(service_account, S)`, `user_id = S`, no email. New cache namespace for the cached state. (A personal key acts as its user; Service keys act as their account)
- [x] 3.2 `request_run_envelope`: the user as sender for a personal key; no sender for a service key. (A personal key owns what it creates)
- [x] 3.3 `api/entrypoints/channel_adapters.py`: decide with the key's principal (the user or the service account). (A personal key acts as its user)
- [x] 3.4 Handlers that read the `users` row by `user_id` (`routers/user_profile.py:48`, `routers/organization_router.py:369`) answer a service key cleanly (403 or 404, no 500). Every `/profile` route refuses a service key with 403. On `release/v0.132.1` the billing router reads the organization owner's row, not the caller's, so it needs no change. (Service keys act as their account)
- [x] 3.5 Integration tests (OSS, and EE with RBAC on and off): personal key role follows the user; removed user refused; other project refused; private agent and session listed; someone else's private session hidden; agent created owned and private; schedule stores the human and its session is owned; organization credential route refused for personal and service keys; service key ownerless with `private` asked; creator leaves; rotation keeps the schedule. Split the M3 tests `test_api_key_never_owns`, `test_parity_api_key_excludes_creator_private` and `test_omitted_visibility_api_key_project` into personal and service cases. (all requirements in `api-keys` and `service-accounts`) Built in `acceptance/sharing/test_personal_and_service_keys.py`. "Other project" and "schedule of a deleted account pauses" are covered by the unit tests of the decision (`unit/access/test_service_account_principal.py`), not end to end, because the cast has one project and a dispatch needs the cron worker.
- [x] 3.6 Rename `_PERSON_CREDENTIAL_KINDS` in `core/access/principals.py` to `_ANSWERING_CREDENTIAL_KINDS`; test that a service key answers an approval and `approved_by` stores the account. (Service keys act as their account)

## 4. Routes

- [x] 4.1 `/keys/` create sets `is_personal`; list and delete add `service_account_id IS NULL`, so a creator still sees and revokes a legacy key; all three routes refuse every caller but a person (a service key, a legacy key and a run credential get 403). (Key kind is chosen by route)
- [x] 4.2 New domain `service_accounts` (`apis/fastapi`, `core`, `dbs/postgres`): `POST /service-accounts/`, `POST /service-accounts/query`, `GET`, `PUT`, `DELETE /service-accounts/{service_account_id}`, and `POST`, `GET`, `DELETE` on `/service-accounts/{service_account_id}/keys/`. `VIEW_SERVICE_ACCOUNTS` for reads and `EDIT_SERVICE_ACCOUNTS` for writes, human principals only, path parameters `{service_account_id}` and `{key_id}`, key items with `expires_at`, role from the offered roles and never `owner`, delete removes keys in one transaction and clears the cached records. Key creation reuses the prefix and hash code of `api_key_service`. (Service account management; Service account roles; Deleting a service account deletes its keys)
- [x] 4.3 Route tests: permission per role, service key refused, owner role refused, delete revokes keys, schedule of a deleted account pauses. (Service account management; Deleting a service account deletes its keys)
- [x] 4.4 Regenerate the Fern client. (Service account management)

## 5. Conversion

- [x] 5.1 `api/scripts/service_accounts_preview.py`: read-only report per project (accounts to create or reuse, keys to move, keys to delete with prefix, creator and `updated_at`). It uses the same `plan()` as the conversion revision `oss000000073`. Run it on a copy of production; the owner reviews it before the release (the run on a production copy is a deploy checklist step, not done in the pull request). (One-time conversion of existing keys; Role of a converted service account)
- [x] 5.2 Conversion revision `oss000000073` in `core_oss` (after the schema `oss000000071` and the index `oss000000072`): batched conversion with the same report logged before any delete. Account name "API keys of {email}" (the creator's email; the user id when the email is NULL), description "Made from old API keys". Test on a fixture with an owner, an editor, an organization admin who is `editor` in the project, an organization member with no project membership, a removed member, a deleted user, a key with no creator and a hidden key. (One-time conversion of existing keys; Role of a converted service account)
- [x] 5.3 Deploy checklist line: list schedules and subscriptions paused with `missing_principal` since the deploy started, and resume them. (Service keys act as their account)
- [ ] 5.4 Next release: a revision that runs the same conversion (`convert()` of `oss000000073`, idempotent) for the legacy keys that old pods created during this release's rollout. It finds each pair's account by its derived id. Check the count first with `api/scripts/service_accounts_preview.py`. (One-time conversion of existing keys)
- [x] 5.6 Revision `oss000000074`: delete the hidden keys (made for the app containers that v0.36.4 removed) and each live service account that holds only hidden keys, with a hard delete; hidden keys and accounts that stored work runs as are kept. `oss000000073` moved them like every other key (owner decision 2026-12-02: do not keep them). Downgrade is a no-op. (One-time conversion of existing keys)
- [ ] 5.5 Next release: remove `_PREVIOUS_NAMESPACE` (the second principal-record cache namespace) from `dbs/postgres/access/dao.py`, once no pod of the previous release runs.

## 6. `/m`

Parallel with sections 2 to 5 once 4.4 lands. Draw the screens on the canvas first and get the owner's approval.

- [x] 6.1 Personal keys tab: new title, description and empty-state text (seven languages). (Key kind is chosen by route)
- [x] 6.2 Service accounts tab in the Project scope: tab key, label, visibility gate (`VIEW_SERVICE_ACCOUNTS`), loader (`web/packages/agenta-settings/src/navigation.ts`, `web/mobile/src/features/settings/settingsTabs.ts`, `settingsTabRegistry.tsx`). (Service account management)
- [x] 6.3 List, create dialog (name, role), account view (role picker, key table reused from `ApiKeysPage`, shown-once dialog, delete key; each data adapter gives the table its delete argument: the prefix for `/keys/`, the key id for a service key), delete account with confirm. Data in `@agenta/settings` beside `useApiKeys`. (Service account management; Service account roles)
- [x] 6.4 One resolver in `@agenta/entities` turns an actor id into a display name: a member's name, else a service account's name, else the existing unknown-author fallback. Every `/m` place that shows who created an item uses it (design: Naming). (Service keys act as their account)
- [x] 6.5 Run `pnpm lint-fix` in `web`. Live QA as a real user: make an account, make a key, call the API with it, change the role, delete the account.

## 7. Docs

- [ ] 7.1 CONTRACT.md version 7 (done in this change's pull request). (A personal key owns what it creates)
- [x] 7.2 New docs page under `docs/docs/administration/access-control/`: personal API keys and service accounts, what each can do, who manages them, and what the update did to old keys. Use the `write-docs` skill and the approved canvas for screenshots and labels. Say "Agenta service account" on first use.
- [x] 7.3 Update every docs page that states today's key behavior (run `keep-docs-in-sync` in the same pull request):
  - `administration/access-control/03-rbac.mdx`: the "View and manage API keys" row becomes "View and manage personal API keys" with every default role; also lines 31, 103 and 130: remove "manage API keys" from the Developer description; new rows for viewing and changing service accounts; line 69 ("An API key acts with the role of the member who created it") becomes the two kinds.
  - `guides/14-share-agents-and-chats.mdx`: lines 15, 22, 115 and 119 say an API key never owns and cannot create a private item. A personal key now owns, is private by default and can set the visibility; a service key keeps today's rule.
  - `concepts/07-automations.mdx` line 49: automations run as the person (personal key) or the service account (service key); deleting a key no longer pauses them, except work created before the update.
  - `reference/api-guide/01-overview.mdx`: authentication names the two key kinds.
  - `administration/security/01-overview.mdx` line 51: remove "Scoped API keys", since keys have no scopes.
