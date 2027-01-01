## Context

On base revision 14d8d22405, SuperTokens verifies a browser session before Agenta resolves its email to a user (api/oss/src/middlewares/auth.py:1178-1276). Admin setup can skip provider identities (api/oss/src/core/accounts/service.py:1316), but reuses email matches (api/oss/src/services/db_manager.py:1396). Signup commits the organization, project and owner memberships separately (api/oss/src/services/commoners.py:61-146). A crash can leave a partial setup.

A personal key already acts as its creator (api/oss/src/services/api_key_service.py:245-256). The middleware records the human sender and project authority in the run envelope, the identity and scope that travel with work (api/oss/src/middlewares/auth.py:800-839). Session admission checks project permissions before using that envelope (api/oss/src/apis/fastapi/sessions/router.py:1062-1084). Account management can still require an interactive session (api/oss/src/apis/fastapi/shared/personal.py:32-44).

The web app starts SuperTokens before requests (web/mobile/src/features/app/AppProviders.tsx:24-33). The profile sets the user, while the project list controls entry and retries after refresh (web/mobile/src/features/app/ContextSync.tsx:18-57, AuthGate.tsx:23-56 and web/mobile/src/lib/context.ts:276-335). Execution reads a bearer token (web/mobile/src/features/app/executionHeaders.ts:7-26). Live updates use cookies (web/packages/agenta-sessions/src/watch/watchEventSource.ts:124-145). Logout clears shared state (web/mobile/src/features/auth/useLogout.ts:18-37). A future client must isolate credentials, cookies and caches by server. Never retry a failed company operation against a personal server.

## Goals / Non-Goals

Prove setup and return through the existing API. Keep enterprise sign-in and directory provisioning separate from permissions. No changes to the web app, enterprise protocols, device enrollment or execution.

## Decisions

| Choice | Trade-off |
| --- | --- |
| **Trusted in-process setup** | Requires privileged database access before the API starts. |
| Public first-use endpoint | Requires a separate first-use authorization policy. |
| **Existing personal key** | Preserves human authority and revocation. The client must protect a long-lived secret. |
| New browser session type | Could support interactive account management but needs a new issuer and refresh policy. |

The installer calls `create_local_owner()` once before serving traffic, with a dedicated personal database and cache. The function lives in api/oss/src/services/commoners.py and takes no request inputs. It uses the existing username default and leaves the organization name unset. LocalInstallationNotEmptyError signals a repeat attempt. Lock initial creation and refuse any existing user, organization or project. Generate one UUID for UserDB.id, the principal used by memberships and keys. Only create_local_owner assigns both UserDB.uid and UserDB.email the string `local:<uuid>`. The profile returns these strings unchanged. This value has no @ sign, so get_user_with_email rejects it before lookup (api/oss/src/services/db_manager.py:783-790). Extract the existing initial organization, membership and default project inserts into one shared transaction helper. Remote signup retains its defaults and subsequent subscription steps. Local setup skips default testsets, evaluators, environments, subscriptions and telemetry.

Use `insert_api_key` (api/oss/src/dbs/postgres/access/api_keys.py:13-49) in the same transaction. Return the generated credential as a redacted Python SecretStr after commit. Its database record binds the project and user. On return the client sends the saved key only to the personal API. The profile and project endpoints supply identifiers. No identity lookup by an owner label, address or last selected project.

## Risks / Trade-offs

Anyone with the key can act as the owner. The trusted caller must store it securely. A lost response after commit requires separate recovery. Repeating setup cannot reissue a key. The API proof covers admission of a new request. Device dispatch and client credential storage are separate work.

## Migration

The API key cache stores a principal reference and scope. Each request supplies its own credential. Old and new processes treat each other’s successful entries as misses during rollout. They still share the same refusal entries. The browser session cache uses a distinct scope key. After SuperTokens verifies the session, Agenta signs a request credential even on a cache hit. This costs one signature per request and keeps the existing signing lifetime. Old records expire on their normal schedule. No schema or environment changes. Existing servers never call setup.

## Initial membership writes

The private _insert_organization helper in commoners.py owns the new organization exception for signup and POST /organizations/ for the first owner of a new organization and its first project. It flushes both owner memberships in the caller's transaction. MembershipsService.set_member_role protects an existing owner (api/oss/src/dbs/postgres/memberships/dao.py:486-495). MembershipsService.create_project opens its own transaction (dao.py:583-629), which would survive failed key creation. Neither can initialize the pair atomically with a new user and key. Both create_organization and create_local_owner must await invalidate_access_caches with the owner and project IDs after commit. All subsequent membership changes stay with MembershipsService.
