# Tasks

Each milestone ships on its own pull request (A4 on two) into the open release branch. Parentheses
name the spec requirement. Every pull request runs the review loop and `pr-ready`; none merges
without the owner's approval.

## Plan

| Milestone | Size | Depends on | Parallel group | Merge order |
| --- | --- | --- | --- | --- |
| A1 One place for model facts | S, about 12 files, 1 to 2 days | PR 8762 | 1 | 1 |
| A2 Catalog follows the newest Pi list | M, about 10 files plus two generated files, 2 to 3 days | PR 8763; A1 merged first (both edit `model_catalog.py`) | 1 | 2 |
| A3 Real-run check | M, 1 new script, 1 runner change, 2 days | contract of A1 (`resolved_id`) | 1 | 3 |
| A4.1 Billed prices | M, about 6 files, 1.5 days; must ship before 2027-01-01 | PR 8761 | 1 | 4 |
| A4.2 Shown prices | S, about 5 files, 1.5 days | A2 (the generator) | 2 | 5 |
| A5 Daily skill | M, skill text and 3 scripts, 2 to 3 days plus one trial run | A2, A3, A4.1 contracts final | 2 | 6 |
| A6 Operation | S, small skill fixes over about one week | A5 merged | 3 | 7 |

Group 1 starts together. A2 can be written in parallel with A1 and merges after it. Group 2
starts when A2's generator contract and A3's command are final in this spec; it does not wait for
the merges.

Prompt check, for every milestone that touches the SDK, API or runner: run
`cd sdks/python && uv run --no-sync python -m pytest oss/tests/pytest/unit/test_supported_llm_models.py oss/tests/pytest/unit/agents -q`;
on the dev stack, run one prompt in the classic prompt playground and one completion app call with
an OpenAI key and one with a Gemini key, and compare the model field's `choices` and `x-ag-metadata`
in the completion service schema before and after the change. They must be equal, unless the
milestone says otherwise.

## A1. One place for model facts

- [ ] 1.1 `capabilities.py`: build `CODEX_MODELS` and `CLAUDE_MODEL_ALIASES` from the ids of `codex_models.curated.json` and `claude_models.curated.json`. (Codex and Claude model lists come from their catalog files)
- [ ] 1.2 Remove `CODEX_ACCEPTED_MODELS` from `test_capabilities_codex.py`; keep the checks that compare the catalog with the published lists.
- [ ] 1.3 `api/oss/src/core/secrets/enums.py`: `SUBSCRIPTION_PROVIDER_MODELS[CLAUDE]` reads `CLAUDE_MODEL_ALIASES` (same pattern as PR 8762). The existing test in `api/oss/tests/pytest/unit/secrets/test_subscription_provider.py` stays.
- [ ] 1.4 `model_catalog.py`: add `resolved_id: Optional[str]` to `ModelCatalogEntry`; set it on the `sonnet`, `haiku`, `opus` and `fable` entries. (Each Claude short name records the model it runs)
- [ ] 1.5 `pricing.py`: build `MODEL_ALIASES` from the Claude catalog's `resolved_id` values. Replace `PRICE_MAP_ADDITIONS` with a registration of catalog prices (Pi, Claude and Codex catalogs) for each model whose LiteLLM key is missing, keyed as LiteLLM spells it (`openai/` and `anthropic/` stripped, `gemini/` and `openrouter/` kept). For an Anthropic model, set the one-hour cache write price to twice the input price, Anthropic's published rule, so Claude runs (which write one-hour cache entries) keep today's price. (Tracing prices models LiteLLM lacks from the catalog)
- [ ] 1.6 `services/runner/images/sandbox/daytona/test_build_snapshot.py`: a test that the Claude model ids grepped in `build_snapshot.py` equal the catalog's `resolved_id` values.
- [ ] 1.7 `types.py`: use `_DEFAULT_AGENT_MODEL` in `ModelConfig.model`, `AgLLM.model` and `_model_catalog_type()`; define it above its first use. (The default model id is written once per language)
- [ ] 1.8 `useModelConfigurePopover.tsx:393`: use the model field's schema default for the fallback draft.
- [ ] 1.9 New `services/runner/tests/unit/harness-pins.test.ts`: read `package.json`, then assert the versions in `Dockerfile.gh`, `Dockerfile.dev`, `build_snapshot.py` (`PI_VERSION`, `PI_ACP_VERSION`, `CODEX_ACP_VERSION`, `CLAUDE_ACP_VERSION`), `daytona.ts` (`PINNED_PI_VERSION`) and `pi-provider-cost-patch.json`. (Pinned harness versions agree)

Files: `sdks/python/agenta/sdk/agents/{capabilities.py,model_catalog.py,data/claude_models.curated.json}`, `sdks/python/agenta/sdk/utils/types.py`, `sdks/python/oss/tests/pytest/unit/agents/test_capabilities_codex.py`, `api/oss/src/core/secrets/enums.py`, `api/oss/src/core/tracing/utils/pricing.py`, `api/oss/tests/pytest/unit/tracing/utils/test_pricing.py`, `services/runner/images/sandbox/daytona/test_build_snapshot.py`, `services/runner/tests/unit/harness-pins.test.ts`, the popover file.

Unit tests: `test_pricing.py` (every Claude alias prices at its `resolved_id`; a catalog-only model is priced from the catalog; a LiteLLM entry is not replaced), `test_model_catalog.py` (every tier alias has a `resolved_id`), the pins test, the snapshot grep test, a `types.py` test that the four defaults are equal.

Boundary check: on the dev stack, `GET /workflows/catalog/harnesses/` before and after: the Codex and Claude records list the same models, now with `resolved_id` on Claude entries. One Claude `sonnet` run on the subscription route shows a cost on its span.

Prompt check: as above; lists equal.

## A2. Catalog follows the newest Pi list

- [ ] 2.1 New `.agents/skills/sync-model-catalog/generate_pi_catalog.py` (uv script): download the npm tarball, check `integrity`, read `dist/providers/data/*.json` and `.manifest.json`, keep `chat` entries of the mapped providers, write both files in the documented shapes, skip writing when `models` is equal, write `--changes-out`, including `installed_pi_price_differences` (read the installed pi-ai version from `services/runner/package.json` and compare its entries' base prices with the catalog). In A2 the price is Pi's price; A4.2 adds the agreement rule. Remove `generate_pi_models.mjs`. (The catalog follows Pi's newest npm release)
- [ ] 2.2 `model_catalog.py`: add `reasoning: Optional[bool]`; drop the `additions` handling and its docstring text. `pi_models.curated.json`: remove `additions`; keep overlay keys whose id is in the new catalog, and list dropped overlay keys in the pull request. (No hand-written model entries)
- [ ] 2.3 Regenerate both files from pi-ai 1.7.0.
- [ ] 2.4 `pi-model-config.ts`: import `config/pi-models.generated.json`; replace `PI_MODELS_AHEAD_OF_CATALOG` and `entryAheadOfCatalog` with a lookup in that file; on a built-in provider, when the installed Pi lacks the model, return the file's full entry after the `api` check; write nothing for a model the installed Pi has; keep the routing-variant and sibling-compat paths for ids the file lacks. (A model the installed Pi lacks gets its full runner file entry; An entry the installed Pi cannot speak is refused)
- [ ] 2.5 `buildPiModelConfigPlan` and `serializePiModelsJson`: carry the file's facts on the model entry by the lookup rule; drop `api`; drop `compat` when the APIs differ; drop `reasoning` and `thinkingLevelMap` on the Gemini-protocol route; serialize the whole entry, not only `id`. (Custom-provider and gateway routes get catalog facts)
- [ ] 2.6 Comparing test in the runner: SDK file and runner file agree both ways. (The runner and SDK files agree)
- [ ] 2.7 Update `PROVIDER_DEFAULT_MODELS` comments that mention `additions`; check `test_curated_default_models_exist_in_the_pinned_pi_catalog` still passes; remove `test_a_curated_addition_never_shadows_a_generated_entry`.
- [ ] 2.8 `.agents/skills/sync-model-catalog/SKILL.md` job 1: the new generator command; remove the `additions` and `PI_MODELS_AHEAD_OF_CATALOG` instructions.
- [ ] 2.9 `capabilities.py` `_pi_models`: list every Pi catalog id, so a new model in the generated files shows in the Pi picker without a `supported_llm_models` change; the prompt playground keeps `supported_llm_models`. (The catalog follows Pi's newest npm release)

Files: `.agents/skills/sync-model-catalog/{generate_pi_catalog.py,generate_pi_models.mjs,SKILL.md}`, `sdks/python/agenta/sdk/agents/{model_catalog.py,capabilities.py,data/pi_models.generated.json,data/pi_models.curated.json}`, `sdks/python/oss/tests/pytest/unit/agents/connections/test_model_catalog.py`, `services/runner/config/pi-models.generated.json`, `services/runner/src/engines/sandbox_agent/pi-model-config.ts`, `services/runner/tests/unit/{sandbox-agent-pi-model-registration.test.ts,sandbox-agent-pi-model-config.test.ts,pi-model-config-gemini-native.test.ts}`.

Unit tests: registration writes the full file entry for a model the registry lacks and nothing for one it has; refuses an unknown `api` with the version in the message; keeps the variant path; custom-provider entry carries facts, drops `compat` across APIs, drops `reasoning` on the Gemini route; `my-llama` stays `{ id }`; comparing test; SDK loader test for `reasoning`.

Boundary check: on the dev stack with Pi 1.5.2 installed: `GET /workflows/catalog/harnesses/` lists `gemini/gemini-4-neon` with price and context window in the Pi record's `model_catalog`; real Pi runs of `gemini/gemini-4-neon` on routes `direct`, `gateway` and `builtin`, and of `openai/gpt-6.2-sol` on `gateway`, answer and call a tool; the runner log shows the `models.json` plan; each span has a cost above zero.

Prompt check: as above. `supported_llm_models` is not changed by A2.

## A3. Real-run check

- [ ] 3.1 New `.agents/skills/sync-model-catalog/check_model_runs.py` (uv script): parse `--case`, build the agent template per route, run the `chat` and `tool` journeys from `qa_product.py`, read spans with `POST /tracing/spans/query` after the run ends (spans land at run end), read the catalog entry from `GET /workflows/catalog/harnesses/`, classify with `out_of_credit()`, write the table and JSON. (One command checks a model on a harness and a route; Each case asserts six checks; Results as a table and a JSON file)
- [ ] 3.2 `model_matches`: `model_substituted` is false; when `answered_model` is present, it equals the requested id without its provider prefix (Pi, Codex), or the catalog's `resolved_id` for a Claude alias, or the concrete id for a Claude concrete id. No comparison across spellings. (Each case asserts six checks)
- [ ] 3.3 `model.ts` and `otel.ts`: `applyModel` reports whether it substituted (tier alias, context-hint variant, or another provider after `piProviderId`); stamp `agenta.model.selected` and `agenta.model.substituted` on sandbox-agent LLM spans. Unit tests in `sandbox-agent-model.test.ts`. (Runs record the model that was selected)
- [ ] 3.4 Route `subscription`: reuse the gate's S1, S2 and C1 connection shapes. (Subscription logins are checked through the sidecar)
- [ ] 3.5 A short section in `sync-model-catalog/SKILL.md`: the command, the routes, the env vars, and how to start the subscription sidecar (`subscription-sidecar` skill).

Files: the new script and its unit test `test_check_model_runs.py` beside it; `services/runner/src/engines/sandbox_agent/model.ts`, `services/runner/src/tracing/otel.ts` and their tests; `SKILL.md`.

Unit tests: case parsing; status per check outcome; `no_credit` vs `fail` on the error texts of `test_out_of_credit_skip.py`; expected-model rule; JSON shape; exit code.

Boundary check: run the command on the dev stack for `pi_core,openai,openai/gpt-6.2-sol,gateway`, `pi_core,gemini,gemini/gemini-4-neon,direct`, `pi_core,agenta,google/gemini-3.8-flash,builtin`, `codex,openai,gpt-5.6-luna,gateway` and `claude,anthropic,sonnet,subscription`; attach `results.md` to the pull request.

Prompt check: not needed (no SDK or API change).

## A4.1 Billed prices

- [ ] 4.1 `rate_card.py`: `DatedVendorRates`, `VENDOR_MARKUP`, `billed_rates()`, `VENDOR_TOKEN_RATES` as dated lists, `token_rates_for(..., at)`, `_version()` over dates and billed rates. Move each row's vendor price from its comment into `vendor_rates`; the billed amounts are derived. Add the 2027-01-01 rows for Gemini 3.7 and 3.8 Flash (vendor $1.50 / $0.15 / $7.50). (Rate card rows have a start date)
- [ ] 4.2 `charges.py`: pass `at=command.created_at`.
- [ ] 4.3 Tests in `test_measurements_charges.py`: row choice at the boundary second, the late redelivery, the version on a date change, the markup test. (Billed rates stay at or above vendor cost times the markup)
- [ ] 4.4 Docs table: add the "From" column and the 2027-01-01 rows; test that its rows equal the rate card rows, without reading today's date. A row leaves the docs only with its rate card row. (The docs credit table equals the rate card)
- [ ] 4.5 New `.agents/skills/sync-model-catalog/check_rate_card.py` with its vendor-source table and a unit test on a stored models.dev v2 sample. (The cost check looks 30 days ahead)

Files: `api/ee/src/core/measurements/{rate_card.py,charges.py}`, `api/ee/tests/pytest/unit/measurements/test_measurements_charges.py`, `api/ee/tests/pytest/unit/wallets/test_wallets_stream_redelivery.py` (it patches `TOKEN_RATES`), `docs/docs/administration/billing/01-plans-and-credits.mdx`, the new script.

Boundary check: on an EE dev stack, one builtin Pi run of `google/gemini-3.8-flash`; the debit's amount equals the current row's rates applied to the measurement's tokens, and its `pricing_version` equals `RATE_CARD_VERSION`.

Prompt check: not needed (EE billing only).

## A4.2 Shown prices

- [ ] 4.6 `generate_pi_catalog.py`: fetch models.dev v2 (apply date multipliers for the run date, global region, standard tier), LiteLLM `main` and OpenRouter; set each price field by the two-of-three rule; leave `pricing` null and `cost` absent when no two agree; list price changes and Pi differences in `--changes-out`. (A shown price needs two agreeing sources)
- [ ] 4.7 Regenerate both files.
- [ ] 4.8 `api/docker/Dockerfile.gh` and `Dockerfile.dev`: `ENV LITELLM_LOCAL_MODEL_COST_MAP=True`. (The API prices traces from reviewed data)
- [ ] 4.9 Check on the dev stack where the prompt playground's price labels come from. If the API serves any of them, list the labels that change in the pull request.
- [ ] 4.10 Read the model name on one builtin run's span; if tracing finds no price for it, add the gateway spelling (`google/<id>`) to the catalog price registration of 1.5.

Files: the generator and its unit test with stored source samples, the two generated files, the two Dockerfiles, `pricing.py` only if 4.10 needs it.

Unit tests: agreement within 1%; two sources disagree with the third; one source only; date rule applied; OpenRouter id uses OpenRouter's price.

Boundary check: `GET /workflows/catalog/harnesses/` shows Gemini 4 Argon at $4 input; a Pi run of `gemini/gemini-4-argon` on `gateway` has a span cost computed at $4 per million input tokens; the API container log shows no request for LiteLLM's remote price file.

Prompt check: as above; model lists equal; price labels listed if 4.9 finds API-served labels.

## A5. Daily skill

- [ ] 5.1 `SKILL.md` daily section: the entry prompt, the steps in order, the open release branch rule (newest `release/v*` on origin), the branch rule (continue the open catalog pull request), deploy to a local dev stack, the run-check case table (harness and routes per model), the pull request body (table of changes, drafts marked, source versions, run-check table), never merge, the report, the state file. (The daily run follows the sync-model-catalog skill)
- [ ] 5.2 Extend `audit_provider_models.py`: Anthropic (`GET /v1/models` with a key), OpenAI and Google (models.dev v2, tier table), OpenRouter (existing); output a proposal JSON for `supported_llm_models` and `PROVIDER_DEFAULT_MODELS`. (Recommended models follow the rules)
- [ ] 5.3 New `check_harness_versions.py`: npm `latest` for pi-coding-agent, pi-acp, claude-agent-acp, codex-acp and `@openai/codex` against the pins; run `codex_bundled_models.py` on the newer Codex and `probe_claude_models.mjs` on the newer Claude SDK; output which new models need which version. (A harness update is part of the run when a model needs it)
- [ ] 5.4 Report and state writers (a small module used by the session), with the documented shapes. (The report and state are machine readable)
- [ ] 5.5 The "nothing changed" path. (Nothing changed means no pull request)
- [ ] 5.6 Trial: one separate session runs the daily job against the dev stack as if it were the daily run; fix the skill until one run works from start to end.

Files: `.agents/skills/sync-model-catalog/{SKILL.md,audit_provider_models.py,check_harness_versions.py,daily_state.py}` and unit tests for the scripts.

Unit tests: rule application on stored provider samples (preview skipped, unknown family reported, OpenRouter order kept); version comparison; state round trip; report outcome per case.

Boundary check: the trial run's pull request and report.

Prompt check: the trial pull request lists any `supported_llm_models` change in its table; run the prompt check on that branch.

## A6. Operation

- [ ] 6.1 The orchestrator starts the separate session with the entry prompt on Sonnet about every 24 hours, reads `state.json` and the report, and corrects the skill after each run.
- [ ] 6.2 After about one week of good runs, the schedule moves to that session.
- [ ] 6.3 What the orchestrator needs from the skill: the entry prompt, `$AGENTA_MODEL_SYNC_HOME/state.json`, `runs/<date>/report.json` and `report.md`, and the rule that the session's last message is `report.md`.
