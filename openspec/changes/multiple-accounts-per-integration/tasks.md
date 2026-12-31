# Tasks

## 1. Contracts (first, blocks the rest)

- [x] 1.1 Update `docs/design/composio-tools-rework/contracts.md` sections 1, 5 and 7 and `runtime-tools.md` (inputs, refusals, search output, "V1 constraints") to the shapes in `design.md`. Section 5: the key is an opaque policy key and the entry's integration comes from `integration` or the key. `runtime-tools.md:195`: `connected_integrations` is derived from each policy entry's integration, not from the keys. Section 7: `accounts` holds names only, and `connected_integrations` stays plain integration names.
- [x] 1.2 Add the golden fixture `run_request.gateway_connection.multi_account.json` beside `run_request.gateway_connection.json`, and leave the existing fixture unchanged.

## 2. Runner (parallel with 3 after 1)

- [x] 2.1 `protocol.ts`: add optional `integration` and `account` to the gateway policy entry.
- [x] 2.2 `gateway-policy.ts`: add one helper that gives an entry's integration (`integration` field, else the key). Use it in `normalizeGatewayPolicy`, `planGatewayRun`, the scoped search lookup and refusal text, the unscoped search `toolkit_versions` map (keyed by integration), and `connected_integrations` (plain names, deduplicated). Resolve the entry in `planGatewayRun` from `integration` plus optional `account`; add the missing-account and unknown-account refusals as plain text. Require `account` when the integration's entries carry `account`, not by entry count.
- [x] 2.3 `gateway-policy.ts`: add `accounts` to search hits of integrations whose entries carry `account`; list account names in the empty-result and refusal texts.
- [x] 2.4 `relay.ts`: use `gmail (work).TOOL` as the display only. Keep the rank key `<integration>.<tool>` and keep `approvedCallKey` unchanged.
- [x] 2.5 Unit tests: routing per account, missing and unknown account, one named account left after resolve, per-account permissions, approval scope, unscoped search with accounts, single-account payload unchanged, wire-contract test against both goldens.

## 3. SDK (parallel with 2 after 1)

- [x] 3.1 `tools/models.py`: add optional `account` to `GatewayConnectionToolConfig` with the pattern.
- [x] 3.2 `tools/compat.py`: replace the one-per-integration check with the rules in the spec (account required when several, unique, no repeated slug, at most one `user` entry).
- [x] 3.3 `platform/gateway.py`: key slices by integration and policy entries by `<integration>:<account>`; add `account` to the `run_tool` schema only when an entry has `account`. Leave `search_tools` unchanged.
- [x] 3.4 `wire_models.py` and `utils/wire.py`: optional `integration` and `account` on the policy entry.
- [x] 3.5 `platform_instructions.py`: list account names; tell the model to pass `account` for every integration whose entries carry `account`, and that a missing-account or unknown-account refusal may be corrected while a permission refusal may not. Keep the prompt unchanged for agents without account names.
- [x] 3.6 `agenta_builtins.py` and `op_catalog.py`: replace the one-per-integration text and give the account key form.
- [x] 3.7 Tests: config validation, resolver keying, golden round trip.

## 4. API (parallel with 2 and 3)

- [x] 4.1 `core/workflows/change_set.py`: key with `:<account>` when present; update the `ITEM_NOT_FOUND` hint; the commit gate in `core/workflows/service.py` runs the SDK list rules on `gateway_connection` entries.
- [x] 4.2 Unit test for both key forms.

## 5. Playground (after 3; canvas design first)

- [ ] 5.1 Draw the tool list rows and the add drawer with two accounts on the canvas, from the captured `/m` DOM, and get approval before building. Show the new account-name field and the "add another" action next to the "Shared account" picker, with labels that differ from it.
- [x] 5.2 `toolUtils.ts`: identity and upsert by integration plus account; one row per entry. Rename `GatewayConnectionAccount` and `setGatewayConnectionAccount` to `GatewayConnectionSource` and `setGatewayConnectionSource`, rename their `account` parameter to `source`, fix the comment at `toolUtils.ts:276`, and update the callers (`useAgentTools.ts`, `IntegrationAccountBlock.tsx`, `accountSourceWrites.test.ts`).
- [x] 5.3 `AgentIntegrationDrawer.tsx` (now `IntegrationCatalog.tsx`, in the add view): "Add another account" for an added integration; prefill `account` from the connection name for both entries; let the author rename it.
- [x] 5.4 `agenta-entities/.../commitDiff/identity.ts`: use the change-set key string as the identity, so `:<account>` is added by the same rule.
- [x] 5.5 Update `gatewayConnection.test.ts` case F16 (replace vs append) and add multi-account cases.

## 6. Verify

- [ ] 6.1 Live QA on a dev stack with two Gmail connections: an agent sends from `work`, reads from `personal`, refuses without `account`, and an agent with one Gmail behaves as before.
