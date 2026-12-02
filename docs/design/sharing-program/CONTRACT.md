# Sharing program: normative contract

Status: partly implemented. Section 14 marks what shipped. Version 7 (2026-12-01, amended 2026-12-02: a personal key may do organization actions, section 6; a service account may create channel bindings, section 4): M6a moves to its own change `service-identity`; a personal API key acts fully as its user and owns what it creates (owner decision 1, 2026-12-01); service keys act as a service account; installations and stored `api_key` references stay; no `source` field (sections 3, 4, 6, 7, 14). Version 6 (2026-11-02): follows what shipped for M7 (the accounts package, v0.128.0), `small-team-roles` (v0.128.1), M10 (v0.127.2) and needs setup (v0.128.0). Version 5 (2026-10-28): adds the owner decisions of 2026-10-28 for M7 in sections 4 and 14. Version 4 (2026-10-26): adds the owner decisions of 2026-10-26 in sections 4 and 15. Version 3 (2026-10-22) followed three Codex reviews.

This file is the single source for the names, rules and ownership boundaries that the OpenSpec changes share. A change specifies only its own additions and points here for everything else. When a change and this file disagree, this file wins, and the change must be fixed.

Changes: M1 `project-membership-resolver`, M2 `run-principal`, M3 `agent-session-sharing`, M4 `remove-workspaces-org-storage`, M5 `organization-credentials`, M6 `personal-project-and-doors` (M6b to M6d), M6a `service-identity`, M9 `session-trace-privacy` (M9a only; M9b is replaced by `small-team-roles`), `small-team-roles`, M7 `personal-credentials-bindings` (shipped), M8 `agent-use-grants` (deferred design note only), M10 `channel-limits` (shipped), and `agent-needs-setup` (cross-cutting, no milestone number, shipped).

## 1. Tenancy

- The organization is the tenant boundary. Nothing crosses it.
- A project holds membership, execution and resources. A project can be a team, an app, an environment or a client. Do not call a project "a team" in code.
- Workspaces leave the data model (M4) and permission decisions (M1). The classic `/w` app keeps its API shape: where a workspace id is expected, the API answers with the organization id, until `/w` is retired.
- A personal project (M6) has exactly one owner, who must also be a current organization member. Nobody else can be a member.

## 2. Membership (owned by M1)

- One resolver answers: is this user a member of this project, and with which role. Every caller uses it: Bearer authentication, project listing, capability checks, and membership mutations.
- OSS policy: every organization member is a member of every non-personal project, with their organization role. This is a deliberate OSS access change, not a behavior-preserving refactor. The M1 change reports the expansion and the role collapse.
- EE policy: membership comes from `project_members` rows.
- OSS to EE conversion materializes the effective OSS membership as rows, including correcting stale existing rows. EE to OSS expands access, and the runbook says so.
- Before cutover, M1 counts EE organizations with more than one workspace and EE users whose access changes because the workspace gate goes away. The owner accepted the wider access for these cases (2026-10-22): the report lists them and does not block. Only duplicate membership rows block, because the unique index needs them gone.
- Mutations: `MembershipsDAOInterface.set_member_role`, `remove_member`, project creation with seeding in one DAO operation (one transaction), and `transfer_ownership`, which seeds the new organization owner into every project in the same transaction (from M6: every non-personal project; a personal project keeps its single owner). No other mutation methods.

## 3. Principal and run provenance (owned by M2)

```text
PrincipalRef(kind, id)
  kind: human | api_key | installation          # M6a adds service_account; api_key becomes read-only (stored references only); installation stays
  installation.id = one agent binding in one channel connection
  service_account.id = one service account (service_accounts.id)

RunAuthority(principal, organization_id, project_id, restrictions, linked_user_id: UUID | None)
  # linked_user_id: for an installation turn, the linked Slack user whose role is used (else the binding creator's role)
  restrictions: RunRestrictions(agent: AgentRef | None)   # M2 never sets it; decide refuses any non-null value, so a later writer cannot fail open on M2 pods
  # M6d adds: restrictions.doors (door delegation limits). M6a adds no source field: the key id stays in RunContext.origin_id

RunContext(run_id: str | None, parent_run_id: str | None, origin, origin_id: str | None)
  origin: web | api | installation | schedule | subscription | evaluation | child
  # run_id is None for web, direct-API and batch runs, which have no run id in their credential
  origin_id: the key id (api), the binding id (installation), the schedule or subscription id; none for child (use parent_run_id)
```

- A schedule's target agent column does not cascade on delete. Deleting the agent pauses the schedule.

- Schedules, subscriptions and child runs are origins, not principals. A child run inherits its parent's principal and restrictions.
- A turn stores: `sender` (the human who sent it, or the external channel sender as attribution only), the principal, and the RunContext. A session stores ownership and access only. It has no acting principal.
- On approval resume, the turn keeps its original sender and authority. The approver is recorded separately as `approved_by = RunApproval(principal, user_id, external_key)`, which names the approving principal kind.
- Every token mint and every execution boundary takes the trusted RunAuthority: `_prepare_invoke`, `inspect_workflow`, evaluation dispatch, gateway and MCP credentials, child invocation, queued inputs and commands, approval resume, schedule and subscription dispatch. New work never falls back to `human(user_id)`. M2 ships in one deploy (owner decision, 2026-10-22): schedules, subscriptions and evaluation runs get their principal from a backfill in a second revision of the same release (schema expansion first, then the batched backfill); queued inputs, commands and parked approvals without stored authority are cancelled with a clear error; run tokens minted before the deploy are refused, and the run is retried. The migration backfill is the only place that builds `human(created_by_id)` from a stored row, and only for rows that exist at migration time. (M6a: a personal key request builds `human` from its key's `created_by_id` at authentication, because the key is the user.) After the deploy, a trigger without a principal is paused (`missing_principal`) and an evaluation run without one fails.
- The request carries `request.state.principal`, `request.state.authority` and `request.state.credential_kind` (`RequestCredentialKind`: `bearer_session | api_key | run_credential`) next to `user_id`. `check_action_access` keeps its signature and reads the principal from the request. Handlers that use `user_id` do not change. `check_action_access` uses the request's principal only. With no request access, or with a `user_uid` that is not the request's acting user, it fails. A check about another human calls `AccessService.check_human` explicitly.
- API keys (M6a, `service-identity`). A personal key request has the principal `(human, user_id)`, the user as sender, `credential_kind = api_key`, origin `api` and the key id as `origin_id`: it acts fully as its user in the key's project. A service key request has the principal `(service_account, id)`, no sender, and `user_id` holds the account id. A service account is a member of its own project only, with its stored role and no shortcut. A stored `(api_key, K)` reference written before M6a resolves through key K: its service account, or its creator. A key is personal only when M6a code marked it so (`api_keys.is_personal`); a key that an older pod creates during the rollout is a legacy key with the principal `(api_key, K)`, which acts as its creator as before, until the next release converts it. New work never stores `api_key` from a personal or service key.

## 4. Installation execution (M2, used by M3)

Owner decision (2026-10-22): keep today's Slack and Telegram behavior in this program. Restricting installations is a later, additive change.

- M2 records the data: a channel turn's principal is the installation (`installation` kind, id = the binding), and the linked user, if any, is recorded as the sender.
- M2 keeps today's authority for channel turns: the linked user's own role when the Slack user is linked, else the binding creator's role. No installation restrictions are enforced.
- This is not a one-way door. Because the principal and the sender are stored on every turn, a later change can add restrictions (an operation list, bound-agent-only, no child agents) or move linked users to delegated credentials without a data migration.
- Known risk, unchanged from today: a channel user acts with the binding creator's capabilities when not linked.
- M6 keeps this authority and the `installation` principal. M6a (`service-identity`): a service key may create bindings (owner decision, 2026-12-02). When the binding creator is a service account, an unlinked sender's turn uses the account's stored role, and a deleted account refuses it, as a removed member would; a linked sender keeps their own role. M6a does not give channel connections a service account of their own; that stays a possible later step.

Owner decisions (2026-10-26) about channels:

- A private agent may be active in a channel. Everyone in the channel may talk to it, unless the owner sets channel limits (M10). Requiring a "who can talk to it" setup first is not a rule.
- New channel chats of a private agent are private to the agent's owner.
- A chat that came from a channel is not view only in Agenta. A person who may send in the chat writes to it in `/m`, under the same rules as any chat.
- Channel limits (M10) are optional for every agent. They limit where the agent answers and whom it answers. They never change who reads the chats in Agenta. Only the owner changes a private agent's limits.

Personal accounts in channels (M7, as shipped in v0.128.0):

- A Slack or Telegram turn has no run person, because nothing links channel users to Agenta users today. A `"user"` item is left out of a channel turn, and the agent runs without it (`docs/design/accounts-package/spec.md`, section 3.1). The person who created the channel connection or the binding is never the run person.
- Saving or activating a channel binding is never refused because the agent has a `"user"` item (section 15).

## 5. Schedules and subscriptions (M2)

- A schedule stores its executing principal and its target agent (a column).
- Edits keep today's behavior in M2 (owner decision, 2026-10-22): anyone with the edit capability may change a schedule, and it keeps its executing principal. M7 adds the edit rule in section 6, because personal credentials make it matter.
- Subscriptions run through the same dispatcher and get the same current-access recheck before each run. No separate identity system.

- An environment-bound trigger resolves its current target at each dispatch, before the access check and the claim, and the invoke runs the resolved revision. The access check in section 7 authorizes that resolved revision. `artifact_id` is stored only for direct references and is never an authorization target.
- Evaluation runs: the principal is set at create, at an explicit start, and at an explicit rerun; edits and maintenance routes keep it.

## 6. Access decision (M2)

```text
AccessService.decide(*, authority: RunAuthority | None, principal: PrincipalRef,
                     action: Permission | RoleRequirement,
                     project_id: UUID | None = None, resource: ResourceRef | None = None) -> Decision
```

- Order, fixed: (1) membership eligibility, (2) authority restrictions, (3) capability (the organization-owner shortcut applies only here; `small-team-roles` removes the EE no-RBAC shortcut), (4) resource policy (M3 and later).
- From M3, `AccessService` requires a resource policy, and every composition root passes it. Startup fails without it.
- Denial reasons, fixed: `principal_inactive` (a deleted key, a disconnected binding, a removed user), `not_member`, `restricted_by_authority`, `missing_capability`, `resource_denied`.
- The tenant scope comes from the requested project, never from a human identity record.
- Organization-scoped decisions are NOT in M2. M5 adds them with their own policy that EE no-RBAC shortcuts cannot bypass.
- Caching: no cache stores a decision. `decide` runs on every call. Membership is cached per (user, project), including its absence, and invalidated by every M1 membership mutation, so decisions stay fast and fresh; the principal record is cached for `AGENTA_CACHE_TTL` and invalidated on key deletion, binding and connection changes, and user deletion. The exchange mints a run credential only after `decide` allows. Credential exchanges that perform no permission check still check principal eligibility (steps 1 and 2). Revocation takes effect at the next decision. A change can take up to `AGENTA_CACHE_TTL` (300 s) in three known cases: Redis invalidation fails; a read that started before the mutation committed refills the old entry after the invalidation; and the ApiKey middleware state on routes that check no permission. Run tokens live 15 minutes, gateway and mount credentials 12 hours, and live streams recheck every 60 seconds.
- Durable executable work (schedules, subscriptions, evaluation runs) gets one edit rule in M7 (as shipped in v0.128.0, #7919): every save through an edit route writes the caller as the executing principal, so the work runs as whoever saved it last. Pause, resume, archive, delete and worker writes keep the stored principal. A channel installation may not edit a trigger (`edit_from_channel_not_allowed`). A rerun or a copy is new work whose principal is the person who starts it.
- Organization-scoped actions (M5 organization credentials and licenses, M6a organization writes: invites, member roles and removal, organization settings, transfer, delete, domains, SSO, billing) accept a person: a browser-session human, or a personal API key, with the user's own organization role (owner decision, 2026-12-02). A service key, a legacy key and every run credential, also one exchanged from a personal key, are refused, whatever its principal.
- List scopes derive owner and grant eligibility from the principal, never from a creator id. List and direct reads must agree for every principal kind.

## 7. Resource ownership (M3)

M3 design, as built: [interfaces](interfaces/m3/interfaces.md), [technical design](interfaces/m3/technical-design.md), [entry points](interfaces/m3/entry-points.md).

- One rule, applied in this order:
  1. A web or API run turn with a human sender: the sender owns what the turn creates. Channel turns (origin `installation`) never give the sender an owner role, even with a linked sender: a channel session follows its agent (below).
  2. A browser-session request by a human, or a request with that human's personal API key (M6a: principal `human`, the user as sender): that human owns what it creates.
  3. A schedule run whose principal is a human: that human owns what it creates. This includes a schedule made with a personal key.
  4. Anything else (a service key, a stored `api_key` reference, an installation, any subscription, a child run, an evaluation run): the resource is project-visible and has no owner.
- This applies to direct requests and to runs, including agents created by tool calls.
- Every point where a run starts or resumes (a heartbeat without verified continuity, queued dispatch, approval resume, trigger dispatch, channel turn, child invocation) checks the existing session and the execution target of the current turn through `decide`. The target is the revision that the turn runs, resolved at that point; a session's stored references and a trigger's stored `artifact_id` are never authorization targets. A reference that resolves to nothing is denied. A run with no agent reference checks only the session. Every heartbeat is authorized before it writes or answers; only a running steady beat of the admitted run (same turn id as the row, same principal as the Redis admission record of that turn) skips the check, with no Postgres read and no access decision. When the admission record cannot be read, the beat gets the full check.
- Agent and session policy reads are cached per item for `AGENTA_CACHE_TTL` and invalidated after every sharing write, so a warm decision reads no Postgres row. A human's session grants are cached per (project, user) for `AGENTA_CACHE_TTL` (`sharing_user_grants`, also when empty) and invalidated for every user whose grant a sharing write or a session delete changed, so a warm session list reads no grant row. Like the membership cache, a read that races a write can refill the old entry for at most `AGENTA_CACHE_TTL`.
- The backfill touches only legacy rows: agents that exist when the migration runs, and sessions whose `visibility` is null (written by pre-M3 code). A null owner is never a migration marker.
- An ownerless agent has no `agent_access` row, at creation and in the backfill. `agent_access.owner_user_id` is never null.
- Channel sessions follow the agent of the channel turn that creates them (owner decision, 2026-10-26): project-visible and ownerless for a project-visible agent, private and owned by the agent's owner for a private agent. Channel policy takes precedence over the general rule. Members write to channel sessions in Agenta under the same rules as any session. A private agent may answer in channels; only its owner activates a binding of it, and a make-private changes no binding.
- Every session insertion path receives a server-derived initial access policy, including trigger claims (`claim_trigger_delivery`) and heartbeat-first creation.
- An agent and its private access row are committed in one transaction. If no access row exists, the agent is project-visible.
- Rollout (owner decision, 2026-10-22): one release. Enforcement and private writes ship together. Accepted risk: rolling the app back to pre-M3 code makes private items visible to their project.

## 8. Credentials (M5, M7)

- One owner DTO in core: `SecretOwner(kind: organization | project | user, id)`. Storage keeps the existing typed columns (`organization_id`, `project_id`, later `user_id`) with a check constraint.
- Two kinds of reference, never mixed:
  - A named reference carries a scope and a slug: `project` (the default, also when omitted) or `organization`. It resolves only in its own scope; a project row and an organization row with the same slug never stand in for each other. Nothing is inherited or overridden automatically (owner decision, option B, 2026-10-26). This is M5.
  - An exact binding names one credential id and never substitutes another. This is M7.
- An agent with no connection keeps the project's default for the provider; an organization credential is never chosen for it. Every save path writes the connection explicitly.
- Existing slug references keep their M5 named meaning after M7. M7 does not reclassify them as exact.
- Item account source (M7, as shipped in v0.128.0): each item has `account_source`, `agent` (the account the item names, used by every run, today's behavior) or `user` (an account the run person owns). A missing `user` account leaves the item out of the run; only a missing model stops a run. `docs/design/accounts-package/spec.md` is the source for M7 and replaces the `caller_account | project_default | specific` binding of the M7 change.
- Shared-session rule (M7): a session shared with others never releases a user-owned credential. The check and a sticky "used a personal credential" mark on the session are done under one session-row lock, before any personal credential is used. A session with that mark cannot be shared later.
- Organization credential values never reach a user-controlled sandbox. Paths that deliver plaintext refuse organization credentials. The one exception is an organization subscription login (below), which behaves like a project one.
- Organization rows come from the organization that the project row names; a request whose organization differs from it gets none. An admin chooses which projects may use each organization credential (all projects by default; selected projects in EE).
- Organization credentials serve the LLM plane only. The resolver is built per plane; the MCP plane never reads organization rows.
- M5 interfaces and technical design: `interfaces/m5/interfaces.md`, `interfaces/m5/technical-design.md`.
- Organization subscription logins (owner decisions, 2026-10-26 and 2026-10-27). An organization may hold a ChatGPT or Claude subscription login. Only an organization admin creates one; the admin chooses the projects that may use it, like any organization credential. An agent uses it only when it names it (mode `self_managed`, scope `organization`, a slug). Once released to the run, it behaves exactly like a project subscription login of the same provider: the same harness, the same engines (`inprocess`, `daytona` and `local`), and the same delivery. A Claude setup-token travels as an environment credential, like a project one. A ChatGPT login travels in its own wire field (`organizationSubscription`), and the runner sends its refreshes and failures to the organization row (`?scope=organization`). A runner older than M5 does not read that field; the `subscription` field then holds a marker that an older runner reads as an unusable login, so an older runner refuses the run and never falls back to another login. An older runner given an organization Claude token uses that token, which is the login the agent named. Project subscription logins keep today's behavior. User-owned subscription logins are M7.

## 9. Storage (M4)

- Each mount row stores its prefix (after the deployment namespace). Existing mounts keep `mounts/<project_id>/<mount_id>/`. No copy. The layout of new mounts depends on the rollout stage below.
- Storage credentials cover exactly the stored prefix.
- M4a stores the prefix and makes all code read it; new mounts keep the project layout. The M4b mount step, one release later, writes `mounts/<org_id>/<mount_id>/` for new mounts and drops the fill trigger.

## 10. Moves and doors (M6)

- A move is narrow and explicit. Move set: the workflow artifact, its variants and revisions (insert target parents, move revisions, remove source parents), and the agent's mounts. Folder is cleared. Schedules: the old schedule stays paused in the source; a new paused schedule is created in the target when its principal is a target member.
- Refused when: an active run exists, a slug clashes, a reference resolves in the source, or a mount in the move set uses an old path.
- Doors run on the server. The sandbox never gets a credential for another project. Only web runs by a human in their own personal project get doors. Doors are: find agents, read files, run an agent (an execution door).
- Door rule: the parent's delegation limits AND the principal's current access in the target AND the target resource policy.
- Activation gate: the run-an-agent door stays off until `small-team-roles` is live, so the people who can read the child result are the trace-reading roles only. The find-agents and read-files doors do not wait.
- Later, not planned here: a read-sessions operation for agent-to-agent communication, so a run acting as a user can read other sessions that user can read. It reuses `decide` with a session resource, the same check M3 adds. Across projects it becomes one more door. The reader's session then holds a copy of that content, so the R4 sharing rule applies to it.
- A move refuses an agent that is deployed to an environment. It never deletes a deployment.

## 11. Trace privacy (M9)

- M9a: tokens and cost are stored on each turn, and displays read the turn.
- M9b (trace reads filtered by session access) is replaced by `small-team-roles`. Trace content is readable by roles with `VIEW_SPANS`, which is every catalog role except `member`. On Hobby, Pro and OSS, that means owner and admin.
- Private chats are private from members, not from admins and owners.
- The privacy tombstone written by M3 stays until a separate cleanup.

## 12. Migrations and rollout

- Default (owner decision, 2026-10-22): one release per milestone and the least operational work. Pre-PMF, no paying users. Split a rollout only when a step cannot work otherwise, and say why. Cancelling or failing a few in-flight items once is acceptable; a destructive migration that needs the `migration:destructive-approved` label is acceptable.

- Shared schema changes go once in `core_oss`. Only EE-only changes (meters) go in `core_ee`.
- Every change follows the Migration gate in `api/AGENTS.md` and states its mixed-version behavior (old pods on new schema, new pods on old data) for each durable work type.

## 13. Out of scope everywhere unless a change says otherwise

Generic ACLs, policy languages, a principals table, a runs table, API key scopes, service-account administration before M6, team-to-team moves, write doors, and use grants (M8 stays a deferred note).

## 14. Dependencies and parallel work

Two kinds of dependency. An implementation dependency means the code of one piece calls interfaces of another. A release dependency means one piece must be live in production before another can ship and work. Anything without an arrow can run in parallel.

### Pieces

| Piece | What |
| --- | --- |
| M1 | Membership resolver, project route permissions, demo removal |
| M2 | Principal, run authority, access decision, turn attribution |
| M3 | Private agents and sessions, sharing |
| M4a | Stored mount prefix, read everywhere; project layout kept |
| M4b | Workspaces out of the data model, meter re-key (EE); the M4b mount step: organization-keyed paths for new mounts, drop the fill trigger |
| M5 | Organization credentials |
| M6a | Service accounts, personal and service API keys (`service-identity`) |
| M6b | Personal projects and the personal agent, new agents start personal |
| M6c | Sharing by move |
| M6d | Doors (find agents, read files, run an agent) |
| M9a | Cost and token usage stored on each turn |
| M9b | Trace reads filtered by session access. Replaced by `small-team-roles` |
| small-team-roles | The `member` role, roles enforced on every plan, offered roles per plan |
| M7 | Personal credentials and bindings, durable-work edit rule |
| M8 | Use grants (deferred, not planned) |
| M10 | Channel limits: where an agent answers and whom it answers (Slack first, then Telegram) |
| Needs setup | `agent-needs-setup`: one check and one UI state for an agent that names an item that is missing where it runs |

### Implementation dependencies (who can start when)

| Piece | Needs the code of | Can start in parallel with |
| --- | --- | --- |
| M1 | nothing | M4a, M9a, M5 |
| M2 | M1 (resolver, AccessService) | M3 schema and DAO, M4a, M5, M9a |
| M3 | M1, M2 (decide, RequestAccess, turn sender) | its migration, DAO and web UI can be built against the interfaces while M2 is in progress |
| M4a | nothing | everything |
| M4b | M1 (no permission reads workspaces) | M3, M5 |
| M5 | M2 for `credential_kind` only | M3, M4 |
| M6a | M2 | M6b |
| M6b | M1, M3 | M6a |
| M6c | M3, M4b mount step, M6b (it calls `is_organization_keyed`) | M6d |
| M6d | M2, M6b | M6c |
| M9a | nothing | everything |
| M9b | replaced by `small-team-roles` | |
| small-team-roles | M1, M2 (`AccessService`) | M6 |
| M7 | M5, M6a, M3 (session personal-use mark) | shipped |
| M10 | nothing beyond today's channels code | shipped |
| Needs setup | M5 for the organization reasons (`not_shared`); M7 for `needs_personal_account` | shipped |

### Release dependencies (what must be live first)

| Piece | Must be live before it ships |
| --- | --- |
| M1 | nothing (preflight report fixed first: no duplicate rows) |
| M2 | M1, or ships in the same release |
| M3 | M1 and M2 |
| M4a | nothing |
| M4b | M1 (the M4b mount step needs nothing but M4a live) |
| M5 | M2, or the same release |
| M6a | M2 |
| M6b | M3 and M5 (a personal project needs organization keys to be usable) |
| M6c | the M4b mount step and M6b |
| M6d | M6b; the run-an-agent door also needs `small-team-roles`. Doors admit only origin `web`, so they refuse keys and installations without M6a |
| M9a | nothing |
| M9b | replaced by `small-team-roles` |
| small-team-roles | M9a (reduced PR #7881, so chat reads no trace) |
| M7 | M5 and M6a. It shipped without M9b. |
| M10 | nothing. It shipped in v0.127.2 (#7890). |
| Needs setup | nothing for the project scope. It shipped in v0.128.0 with M7 (#7942). |

### Parallel tracks

- Track 1 (critical path): M1, then M2, then M3, then M6b, then M6c and M6d.
- Track 2 (start now, independent): M4a and M9a.
- Track 3 (after M2's types exist): M5.
- Track 4 (after M1 is live): M4b.
- Track 5 (after M3 is live): `small-team-roles`, which replaces M9b and unlocks the run-an-agent door. M7 did not wait for it.

## 15. Agent configuration (owner decisions, 2026-10-26)

- The LLM gateway is always on. The option to turn it off (`AGENTA_LLM_GATEWAY_ENABLED`) is being removed. No change specifies behavior for a deployment with the gateway off.
- No checks at save time. Saving an agent never refuses a reference because the item it names is missing, unavailable or not signed in. Self-managed agents save and run as on v0.125.0.
- A missing item is shown, not refused at save: the `agent-needs-setup` change marks it "Needs setup" when the agent is opened, and only a model item (the model, its model key, or its subscription login) blocks a run.
- The check that finds missing items runs on the server. `/m` calls it in parallel with its other requests, so it adds no wait.
