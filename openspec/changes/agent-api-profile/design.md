## Context

At 14d8d22405, api/entrypoints/routers.py:382-403 initializes SDK tracing, the enterprise application and SuperTokens during import. api/ee/src/main.py:97-180 constructs wallet, subscription, entitlement and billing services together. Access checks still need the plan reader (api/entrypoints/access.py:36-51). Session records use the analytics PostgreSQL engine alongside traces (api/entrypoints/routers.py:837-850). Applications and evaluators share workflow storage with agents (1009-1036). The API builds an evaluations producer at 1075. The lifespan checks both migration chains, starts brokers and sweepers and closes resources at 447-569.

## Goals / Non-Goals

Reuse authentication, membership checks, workflow execution, tools, sessions, interactions, events and jobs. Keep the runner, object store for mounts, PostgreSQL, Redis streams and locks, SuperTokens and installed Python packages. No desktop packaging, alternate storage, identity changes or session protocol changes.

## Decisions

| Choice | Trade-off |
| --- | --- |
| **AGENTA_API_PROFILE=agent or full (default)** | Operator configuration read once per process. Two tested combinations restrict flexibility. Empty selects full. Unknown values fail startup. |
| Separate switches per domain | More combinations could leave a route without its service. |
| **GET /instance/operations** (`fetch_instance_operations`) | Return deployment metadata as a sorted list of distinct public OpenAPI operation IDs in `operations` and its length in `count`. Use FastAPI's effective route table after mounting, including only routes in the public schema. The small response avoids generating the full schema for clients that only need operation names. Clients still check permissions. |
| Infer support from failed requests | A client could confuse access denial with missing routes. |

Keep shared plan enforcement and both migration checks. Reject the agent profile with Stripe billing (env.stripe.enabled), wallets (env.wallets.enabled) or API cost limits (cost_limits_enabled()). Skip unrelated constructors and public and private routes. Keep the shared workflow API and its existing data access rules. Agents also have the application flag (api/oss/src/core/workflows/service.py:7087). Remove dedicated prompt management (/applications, /variants, /ai/services/status and /ai/services/tools/call for prompt refinement), evaluation (/evaluators, /evaluations, /simple/queues), test set (/testsets, /testcases), Stripe billing (/billing) and observability (/tracing, /traces, /spans, /otlp, /queries, /annotations) routes. Remove the public environment routes (/environments) while retaining internal lookup. Omit every listed route's /simple, /preview and /preview/simple forms wherever they exist. Skip InvocationsService and both /invocations and /preview/invocations. The service requires application and tracing services (api/oss/src/core/invocations/service.py:59-65). Use the full profile for invocation history. Omit session feedback because it reads annotations (api/oss/src/apis/fastapi/sessions/router.py:3118). Keep session records, turns and interactions, tools, channels, mounts, triggers and events.

Keep environment reference resolution and embedded skills inside workflows (api/oss/src/core/workflows/service.py:2698-2820,5848). Preserve the continuation and context callbacks (routers.py:1912-1915). Keep the record quota check (api/oss/src/tasks/asyncio/sessions/records_worker.py:409-454) and its plan reader. Preserve AGENTA_API_URL for runner callbacks.

Pass the profile to both workers through Compose. Limit worker defaults and explicit selections (api/entrypoints/worker_queues.py:185 and worker_streams.py:114) to interactions, triggers, channels-inbox, webhooks, records, sessions and events. Keep webhook delivery because the events worker enqueues it for existing subscriptions (worker_streams.py:176-200). Reject explicit evaluation and span consumers in the agent profile. Pass AGENTA_API_PROFILE through .cron-environment too. The fixed schedule (api/docker/Dockerfile.dev:84) must skip queries.sh and meters.sh for the agent profile. Keep spans.sh and its private POST /admin/spans/flush route to delete expired traces. Keep maintenance for triggers, gateways, telemetry, events and records. Preserve shutdown for every started resource.

## Risks / Trade-offs

The web editor falls back to /simple/applications when the primary builder tool lookup fails or returns nothing (web/packages/agenta-entities/src/workflow/state/store.ts:1543-1565). That fallback requires the full profile. Tools that call disabled routes, such as query_spans, also require the full profile. Discovery lists public operations only. Hidden endpoints are outside that contract.

The chat page checks query_session_feedback for ratings, query_spans for trace details and tool durations, and fetch_trace for the trace drawer. When a feature is unavailable, the page hides its controls and skips its requests. On older APIs that return 404 for discovery, the page keeps its previous behavior.

The operator can still collect server timings in both profiles. The agent profile keeps runner usage figures without subsequent trace pricing updates. Shared modules can import types from disabled domains. Test construction and mounted routes in fresh processes. Verify actual persisted records after restart because live Redis updates alone cannot prove durability.

## Migration

No schema changes. Restart with the profile unset to restore full service. Worker defaults follow the same setting.
