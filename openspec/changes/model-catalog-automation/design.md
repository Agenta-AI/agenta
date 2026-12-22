# Design: keep model lists and prices current automatically

All `file:line` references are on `origin/release/v0.132.1` at `e0b6ee3a2e`, unless a line names
an open pull request. Terms used below:

- **Harness**: the agent program the runner starts: Pi (`pi_core`), Claude Code (`claude`) or
  Codex (`codex`).
- **Catalog**: the SDK data files in `sdks/python/agenta/sdk/agents/data/`, loaded by
  `model_catalog.py`. The picker shows their labels, prices and context windows.
- **Route**: the path of a model call. `direct`: the user's key goes from the runner straight to
  the provider. `gateway`: the user's key goes through the Agenta LLM gateway. `builtin`: Agenta's
  own key, billed as credits. `subscription`: a personal Claude or ChatGPT login.
- **Rate card**: `api/ee/src/core/measurements/rate_card.py`, what Agenta bills for builtin use.
- **Pi built-in provider**: a provider the installed Pi ships definitions for (`registry.hasProvider`,
  `pi-builtin-registry.ts`). A **bundled model** is a model the installed Pi ships. Neither is the
  `builtin` route.

## Context

### Where model facts are copied today

| Fact | Source | Copies | Guard today |
| --- | --- | --- | --- |
| Pi models newer than the installed Pi | `pi_models.curated.json` `additions` | `PI_MODELS_AHEAD_OF_CATALOG`, `services/runner/src/engines/sandbox_agent/pi-model-config.ts:225-277` | base rates only, `services/runner/tests/unit/sandbox-agent-pi-model-registration.test.ts:543-575`; context window not compared (SDK says 1,050,000 for GPT-6.2 Sol, the runner keeps 272,000) |
| Codex model ids | `CODEX_MODELS`, `sdks/python/agenta/sdk/agents/capabilities.py:114-126` | `codex_models.curated.json`; `CODEX_ACCEPTED_MODELS`, `sdks/python/oss/tests/pytest/unit/agents/test_capabilities_codex.py:42` | catalog ids equal `CODEX_MODELS`, both checked against the hand copy |
| Claude short names | `CLAUDE_MODEL_ALIASES`, `capabilities.py:101-107` | `claude_models.curated.json`; `SUBSCRIPTION_PROVIDER_MODELS[CLAUDE]`, `api/oss/src/core/secrets/enums.py:144-150`; `CLAUDE_TIER_ALIASES`, `services/runner/src/engines/sandbox_agent/model.ts:50` | API copy and runner copy have tests |
| Model behind each Claude short name | `name` text in `claude_models.curated.json` | `MODEL_ALIASES`, `api/oss/src/core/tracing/utils/pricing.py:20-25`; the binary grep in `services/runner/images/sandbox/daytona/build_snapshot.py:578-581` | none |
| Tracing prices for models LiteLLM lacks | Anthropic price page | `PRICE_MAP_ADDITIONS`, `pricing.py:30-84` | listed rates only |
| Default model id `gpt-5.6-luna` | none | `sdks/python/agenta/sdk/utils/types.py:423`, `:584`, `:1077`, `:1084`; `web/packages/agenta-entity-ui/src/DrillInView/components/PlaygroundConfigSection/useModelConfigurePopover.tsx:393` | none |
| Harness versions | `services/runner/package.json:10-11,28,33,44-45` | `build_snapshot.py:65,67,90,104`; `services/runner/src/engines/sandbox_agent/daytona.ts:49`; `services/runner/docker/Dockerfile.gh:152`; `Dockerfile.dev:123`; `services/runner/src/tools/pi-provider-cost-patch.json:3` | only the cost patch (`tests/unit/pi-provider-cost-patch-pi-version.test.ts`) |

`gpt-5.6-luna` also appears in API data that is not a default model id: the subscription snapshots
in `enums.py` and the evaluator templates in `api/oss/src/resources/evaluators/evaluators.py`.
They are out of scope.

### How the catalog is built today

- `.agents/skills/sync-model-catalog/generate_pi_models.mjs` imports `dist/models.generated.js` of
  the installed pi-ai and writes `pi_models.generated.json`. It maps Pi's provider names to
  Agenta's (`google` to `gemini`, `together` to `together_ai`, `generate_pi_models.mjs:29-40`).
  The file records `"source": "@earendil-works/pi-ai@1.5.2"`.
- `load_pi_model_catalog` (`model_catalog.py:101`) merges the curated overlay (label,
  description, ratings) and appends `additions` (`model_catalog.py:117`) for models the installed
  Pi lacks.
- `ModelCatalogEntry` (`model_catalog.py:67`) has `pricing`, `context_window` and `modalities`.
  It has no reasoning field.
- The Pi picker list is `supported_llm_models` narrowed to the catalog ids (`_pi_models`,
  `capabilities.py:259-293`). `supported_llm_models` (`sdks/python/agenta/sdk/utils/assets.py:15`)
  is also the classic prompt playground's list.

### How the runner tells Pi about a model today

The runner writes at most one provider block into Pi's `models.json` per run.

- `buildPiModelRegistrationPlan` (`pi-model-config.ts:319-358`) runs when the model's provider is
  a Pi built-in provider and the installed Pi lacks the model. It copies a routing-variant base,
  else a `PI_MODELS_AHEAD_OF_CATALOG` entry, else only the `compat` flags that sibling models share.
  PR 8763 translates `gemini` to `google` and `together_ai` to `together` on this path.
- `buildPiModelConfigPlan` (`pi-model-config.ts:476-576`) runs for a custom OpenAI-compatible
  connection and for every gateway route that the API rewrites to `deployment=custom` (builtin
  models, and a Gemini key through the gateway, `api/oss/src/core/gateways/llms/service.py:776-795`).
  It writes `{ id }` only (`pi-model-config.ts:541`, `:559`, `:586`).
- A local subscription run writes no `models.json`, because the Pi agent directory is the
  operator's own login (`services/runner/src/engines/sandbox_agent/environment-setup.ts:277-281`).
- Pi's defaults for an entry with only `id`: price 0, no reasoning, 128K context window, 16K
  output tokens, text input only (pi-coding-agent `docs/models-configuration.md`).

### The newest Pi list

`@earendil-works/pi-ai` 1.7.0 (npm `latest`, published 2026-11-27) ships one JSON file per provider
in `dist/providers/data/<provider>.json`, shaped `{ "<api>": { "<type>:<id>": <entry> } }`, and a
`.manifest.json` with `generatedAt`. Checked on 2026-12-01: the providers Agenta reaches hold 687
entries (types `chat`, `image`, `classifier`), including `google/gemini-4-neon`,
`openai/gpt-6.2-sol` and every model in today's `PI_MODELS_AHEAD_OF_CATALOG`. Each entry carries
`api`, `reasoning`, `thinkingLevelMap`, `input`, `cost` with `tiers`, `contextWindow`, `maxTokens`,
`compat` and `inputLimits`. Reading these files runs no package code.

### Prices today

- Tracing: `pricing.py` uses `litellm.model_cost`. LiteLLM downloads its price file from GitHub
  `main` at import unless `LITELLM_LOCAL_MODEL_COST_MAP` is set. Only the test conftests set it
  (`api/oss/tests/pytest/conftest.py:7`, `api/ee/tests/pytest/conftest.py:7`,
  `sdks/python/oss/tests/pytest/conftest.py:11`). So a production API process takes an unreviewed
  price file at each start, and tests use the bundled copy of the locked LiteLLM.
- Rate card (after PR 8761): one `TokenRates` per `(provider, model)` in `TOKEN_RATES`, vendor
  price x 1.05 written in comments, `RATE_CARD_VERSION` is a hash of the whole table. Charges read
  `token_rates_for(provider, model)` (`api/ee/src/core/measurements/charges.py:55`). A charge is
  fixed at first processing and never recomputed. The measurement command carries `created_at`
  (`api/ee/src/core/wallets/contracts.py:69`).
- Gemini 3.7 and 3.8 Flash double on 2027-01-01 (Vertex pricing page, read 2026-12-01). The rate
  card can only change on that day by a deploy.

## Goals / Non-Goals

Goals:

- Each model fact is written once. A copy reads it, or a test fails when the copy differs.
- A model in Pi's newest npm release is in the catalog. A Pi run of a model the installed Pi
  lacks gets its full facts, with no Pi update; a model the installed Pi bundles keeps Pi's own
  definition.
- A new model is proven by one real run per harness and route before its pull request merges.
- Shown prices follow agreeing public sources; billed prices change only by an approved pull
  request that can be approved before the vendor's change date.
- A daily Claude session does the fixed steps with scripts and opens pull requests. It never
  merges.

Non-goals:

- Same-day availability. A new model reaches users with the next release.
- Models that are not in Pi's newest npm release. There is no hand addition path.
- Automatic recommended models for Mistral, Groq, MiniMax, Together and xAI. Their defaults stay
  hand-kept.
- The LiteLLM price file in the services container (the prompt apps). It stays as today.
- The Daytona snapshot build. It stays a release step.
- Bedrock, Vertex and Azure deployments for Pi, and the `mistralai` name (PR 8763 checks it).

## Decisions

### D1. The newest Pi list comes from the npm package

| Option | Trade-off |
| --- | --- |
| **npm tarball of the newest `@earendil-works/pi-ai`, read from `dist/providers/data/*.json`** | Versioned and reproducible: the version and the npm `integrity` hash identify the input. Reads data, runs no package code. Pi publishes every 5 to 10 days; GPT-6.2 reached npm 3 days after launch. |
| pi.dev `GET /api/models/providers/<id>` | Fresher by hours. Not versioned: the same request gives different data later, so a reviewer cannot reproduce the generated file. |
| The installed Pi | Today's behavior, the main cause of delay. |

The generator records `package`, `version`, `integrity` and the manifest `generatedAt`. It reads
only entries of type `chat` for the providers in its provider map.

### D2. The runner reads a generated copy in its own `config/` folder

| Option | Trade-off |
| --- | --- |
| **The generator also writes `services/runner/config/pi-models.generated.json`; the runner imports it like `config/sandbox-recipe.json` (`services/runner/src/config/runner-config.ts:12`); a runner unit test compares it with the SDK file** | No build change: `config/` is already copied into both runner images (`docker/Dockerfile.gh:75`, `Dockerfile.dev:64`). Runner unit tests already read SDK files by relative path (`sandbox-agent-pi-model-registration.test.ts:543-548`). |
| The runner imports the SDK file directly | The runner image build context is `services/runner` (`hosting/docker-compose/oss/docker-compose.dev.yml:26`), so the SDK file is not in the image. |
| The SDK sends the facts in the run request | A new Pi-specific wire field on a neutral contract, and the runner and services deploy at different versions. |

One model has three spellings: the SDK catalog id (`gemini/gemini-4-neon`, Agenta's provider
names), the Pi id (`google/gemini-4-neon`, also the builtin gateway's name) and the bare upstream
id on a span (`gemini-4-neon`). The provider map between Agenta and Pi names exists twice: in
`generate_pi_catalog.py` and in the runner's `PI_PROVIDER_IDS` (`pi-model-config.ts` after
PR 8763). The comparing test reads both files through the runner's map, so the two maps cannot
drift. `check_model_runs.py` turns a case model into a catalog id with the same map (`google/`
becomes `gemini/`).

The SDK file keeps Agenta's shape and spelling (`gemini/...`). The runner file holds Pi's own
`models.json` entries (`google/...`), because only Pi needs `api`, `thinkingLevelMap`, `compat`,
`maxTokens`, `inputLimits` and price tiers.

### D3. The runner adds a runner file entry only for a model the installed Pi lacks

| Option | Trade-off |
| --- | --- |
| **Only models the installed Pi lacks** | The owner's decision. A model the installed Pi bundles keeps Pi's own definition untouched; a `models.json` entry of the same id would replace it and can downgrade it (comment above `buildPiModelRegistrationPlan`, `pi-model-config.ts:302-318`). A bundled model can run at Pi's bundled price while the picker shows the catalog price (Gemini 4 Argon on Pi 1.5.2: $2 against $4). |
| Every model in the runner file | Run prices equal the picker on every model, but every Pi run replaces Pi's definitions, and how the installed Pi treats `compat` keys from a newer Pi is not verified. |

For a model the installed Pi lacks, the entry carries the full facts of the newest Pi list: price,
context window, max output tokens, reasoning, input types, `compat` and `thinkingLevelMap`. The
runner first checks that the installed Pi speaks the entry's `api` (some model the installed Pi
bundles uses it); if not, it stops the run with an error that names the Pi version that lists
the model. A model that is not in the runner file keeps today's path (routing variant base, then
sibling `compat`).

A price difference between the installed Pi and the newest list, for a model Pi has, is not
overridden. The generator lists it (`installed_pi_price_differences`), and the daily report shows
one row per model. A Pi update removes it.

### D4. One treatment per copy (A1)

| Copy | Treatment | Reason |
| --- | --- | --- |
| `PI_MODELS_AHEAD_OF_CATALOG` and curated `additions` | removed (A2) | The newest Pi list carries these models. |
| `CODEX_MODELS` | read from `codex_models.curated.json` ids | Removes one list. |
| `CODEX_ACCEPTED_MODELS` (test) | removed | A hand copy cannot prove what the Codex build accepts. The daily run reads the build with `codex_bundled_models.py`, and the real-run check runs each model. |
| `CLAUDE_MODEL_ALIASES` | read from `claude_models.curated.json` ids | Removes one list. |
| `SUBSCRIPTION_PROVIDER_MODELS[CLAUDE]` | reads `CLAUDE_MODEL_ALIASES` | Same pattern as PR 8762 for ChatGPT. |
| `CLAUDE_TIER_ALIASES` (runner) | keep the existing comparing test | TypeScript cannot read the Python constant at build time. |
| Tracing `MODEL_ALIASES` | read `resolved_id` from `claude_models.curated.json` | The API already imports the SDK (`enums.py` after PR 8762). |
| Snapshot binary grep | a test compares the grep list with the `resolved_id` values | `build_snapshot.py` runs at snapshot build time, outside the API and SDK. |
| `PRICE_MAP_ADDITIONS` | replaced by catalog prices for ids LiteLLM lacks | Removes a third price list. |
| `gpt-5.6-luna` in `types.py` | one constant, `_DEFAULT_AGENT_MODEL`, used by all four fields | Same value, one place. |
| `gpt-5.6-luna` in the popover | the popover uses the model field's schema default | The SDK already publishes the default in the schema (`types.py:1077`). |
| Harness versions | one runner unit test compares every literal with `package.json` | Smallest: no file reads another at build time. |

### D5. A shown price needs two agreeing sources

| Option | Trade-off |
| --- | --- |
| Pi's price | One source. Pi's `google` list kept the old Argon price on 2026-12-01. |
| **Per price field, a value that two of models.dev v2 (date rules applied for the run date, global region, standard tier), LiteLLM `main` and OpenRouter (for `openrouter/*` ids) agree on within 1%; else no price** | A wrong value in one source does not reach users. A model with one source shows no price until a second source lists it. |
| Agreement plus a bound on the size of a change | Extra machinery. Every price change already waits for the owner in a pull request with a table of old and new values. |

Tiers (long-prompt rates) are copied from Pi's entry. When the agreed base price differs from Pi's,
the generator reports the model, so the pull request shows it.

### D6. The API stops downloading LiteLLM's price file

| Option | Trade-off |
| --- | --- |
| Keep the download | Fresh, but a price changes in production with no review, which breaks the owner's rule that every price change is approved. |
| **`ENV LITELLM_LOCAL_MODEL_COST_MAP=True` in `api/docker/Dockerfile.gh` and `Dockerfile.dev`** | Production and tests price the same way. Models the locked LiteLLM lacks get their price from the catalog (D4). New LiteLLM prices arrive with a LiteLLM version bump. |

The variable is read by LiteLLM at import, before `env.py` loads, so it goes in the image and not
in `api/oss/src/utils/env.py`. The services container is not changed (non-goal).

### D7. Rate card rows carry a start date and their vendor price

```python
class DatedVendorRates(BaseModel):
    effective_from: date          # UTC day the row starts
    vendor_rates: TokenRates      # vendor list price, musd per million

VENDOR_MARKUP = Decimal("1.05")
VENDOR_TOKEN_RATES: Dict[Tuple[str, str], List[DatedVendorRates]]   # sorted by effective_from

# TokenRates stays the shape "micro-dollars per million tokens of each kind"; its docstring
# drops "Our price", because it now holds a vendor price in rows and a billed price as the
# result of billed_rates(). The table name says it holds vendor prices.
def billed_rates(vendor_rates: TokenRates) -> TokenRates:
    """Each field times VENDOR_MARKUP, rounded up to a whole micro-dollar."""

def token_rates_for(*, provider: str, model: str, at: datetime) -> Optional[TokenRates]:
    """billed_rates() of the latest row with effective_from <= at (UTC)."""
```

- `calculate_charge` passes `at=command.created_at`, so a redelivery after a row change is still
  priced by when the call happened. The stored decision is replayed as today.
- A row starts at 00:00 UTC on `effective_from`. For an increase, set it to the vendor's date;
  Google gives no hour, so Agenta may bill the new price up to one day early, never late.
- `_version()` hashes every row's `effective_from` and its billed rates. Adding a future row changes
  `RATE_CARD_VERSION` at deploy, before the row starts; the version plus `created_at` still
  explains every charge.
- Billed rates are derived, not stored: the owner fixed them at vendor price x 1.05, so a row
  holds one set of amounts and a price change edits one number per field. A cache write with no
  vendor price is recorded at the vendor input price, as the comments say today. The
  synthetic mock rows take the same shape, with their synthetic price as the vendor price; their
  pinned test charges change by the factor.

| Option | Trade-off |
| --- | --- |
| **Dated rows in the rate card** | A known change is approved weeks early and starts on time. Small change in one module. |
| A deploy on the change day | A deploy at midnight UTC on a holiday (2027-01-01); a late deploy loses money for good, because charges are never recomputed. |

### D8. The real-run check wraps the release gate journeys

`check_model_runs.py` reuses `qa_product.py`'s `chat` and `tool` journeys and `qa_matrix_lib.py`'s
`out_of_credit()`, and adds four checks: it reads the run's spans with
`POST /tracing/spans/query` (`api/oss/src/apis/fastapi/tracing/router.py:107`) for the model and
the run cost (`run_cost_set`), and it reads the model's entry from
`GET /workflows/catalog/harnesses/` (`api/oss/src/apis/fastapi/workflows/router.py:250`) for the
catalog price (`catalog_price_set`) and context window (`catalog_context_window_set`).

| Route | How the check builds it |
| --- | --- |
| `direct` | `connection.mode = self_managed`, key in the runner's environment. The runner takes the same path as a vault key with the gateway off (`deployment=direct`, `credentialMode=env`). |
| `gateway` | `connection.mode = agenta`, the project's vault key. The dev stack runs with the gateway on. |
| `builtin` | the builtin connection, `pi_core` only. |
| `subscription` | the subscription sidecar's login: Pi with `openai-codex` (gate cell S1), Codex (S2), Claude (C1). |

Three fields, three meanings:

- `answered_model`: `gen_ai.response.model` on the run's LLM span. On Pi it is the provider's
  response model when Pi reports one, else the requested id (`otel.ts:1216`); on Codex it is the
  requested id, which the cost calculator reads (`otel.ts:2329-2334`). So it is independent evidence
  only on Pi with a reported response model; A3 does not change this attribute.
- `selected_model`: the id `applyModel` set on the harness
  (`services/runner/src/engines/sandbox_agent/model.ts:179`), in the harness's own spelling
  (`google/gemini-4-neon`, or `<connection>/<id>` on a custom provider). A3 stamps it on every
  sandbox-agent LLM span as `agenta.model.selected`, next to the existing `agenta.usage.*`
  attributes.
- `model_substituted`: `true` when `applyModel` ran a model other than the id the runner asked
  for (`environment.ts:1771-1774`, already normalized, for example `openai-codex/<id>` on the
  ChatGPT login): a tier alias for a concrete Claude id, a context-hint variant, or the same id on
  another provider after `piProviderId`. A spelling change such as `gemini/` to `google/` is not a
  substitution. The
  runner decides it, because only the runner holds its own request spelling and provider map; the
  cases are the ones `applyModel` already logs (`model.ts:197-202`), plus a provider change. A3
  stamps it as `agenta.model.substituted`.

The check never compares ids across spellings. `model_matches` is true when
`model_substituted` is false and, if `answered_model` is present, `answered_model` equals the
expected upstream id (the requested id without its provider prefix; for a Claude alias, its
`resolved_id`). A Claude Code switch from `claude-fable-5-3` to `fable` sets
`model_substituted`. When `answered_model` is absent, the table says "answered model not
reported" and the case does not fail for that alone.

### D9. The daily run opens at most one catalog pull request and one rate card pull request

| Option | Trade-off |
| --- | --- |
| One pull request with everything | One review. A failing harness update holds an urgent billing fix. |
| **A catalog pull request, plus a rate card pull request only when the cost check finds a gap** | The billing fix is small and can merge alone. |

While the previous day's catalog pull request is open, the next run adds its changes to the same
branch (it merges the release branch in; no force push) and does not open a second one.

### D10. Recommended models follow written rules in a script

`audit_provider_models.py` proposes `PROVIDER_DEFAULT_MODELS` per rule:

| Provider | Rule | Data |
| --- | --- | --- |
| Anthropic | newest `active` model of each `line` | `GET /v1/models` with a key (`line`, `lifecycle`) |
| OpenRouter | the 10 most used models that support tools, in response order | public `GET /api/v1/models?sort=most-popular&supported_parameters=tools&output_modalities=text` |
| OpenAI, Google | newest stable model per tier (largest, fast, small), no previews | models.dev v2 `release_date` and `status`, plus a family-to-tier table in the script |

A family the table does not know is reported for the session to place; the session adds it to the
table in the same pull request. The owner approves every change.

## Contracts

### SDK catalog file: `sdks/python/agenta/sdk/agents/data/pi_models.generated.json`

```json
{
  "schema_version": "1",
  "_generator": {
    "generated_by": ".agents/skills/sync-model-catalog/generate_pi_catalog.py",
    "sources": {
      "pi_ai": {
        "package": "@earendil-works/pi-ai",
        "version": "1.7.0",
        "integrity": "sha512-...",
        "manifest_generated_at": "2026-11-27T16:40:10.684Z"
      },
      "prices": { "read_on": "2026-12-02", "rule": "two_sources_within_1_percent" }
    }
  },
  "models": [
    {
      "id": "gemini/gemini-4-neon",
      "provider": "gemini",
      "source": "pi_generated",
      "name": "Gemini 4 Neon",
      "pricing": { "input_per_mtok": 3, "output_per_mtok": 15, "cache_read_per_mtok": 0.15, "cache_write_per_mtok": 0, "currency": "USD" },
      "context_window": 1048576,
      "modalities": ["text", "image"],
      "reasoning": true,
      "label": null, "description": null, "ratings": null
    }
  ]
}
```

- New field `reasoning: Optional[bool]` on `ModelCatalogEntry` (a fact). `schema_version` stays
  `"1"`: the envelope's own rule says an additive optional field needs no bump
  (`model_catalog.py`, `ModelCatalog` docstring).
- `pricing` is `null` when no two sources agree.
- `_generator` changes only when `models` changes. The generator does not rewrite a file whose
  `models` content is equal, so an unchanged day has no diff.
- `pi_models.curated.json` keeps `overlay` (label, description, ratings) and loses `additions`.

### Runner data file: `services/runner/config/pi-models.generated.json`

A valid Pi `models.json` document plus the same `_generator` block:

```json
{
  "_generator": { "...": "same as the SDK file" },
  "providers": {
    "google": {
      "models": [
        { "id": "gemini-4-neon", "name": "Gemini 4 Neon", "api": "google-generative-ai",
          "reasoning": true, "thinkingLevelMap": { "...": "..." }, "input": ["text", "image"],
          "cost": { "input": 3, "output": 15, "cacheRead": 0.15, "cacheWrite": 0 },
          "contextWindow": 1048576, "maxTokens": 65536, "compat": { "...": "..." },
          "inputLimits": { "...": "..." } }
      ]
    }
  }
}
```

- Keys are Pi provider ids. Each entry is Pi's entry minus `provider`, `baseUrl` and `type`, minus
  `compat.allowedFallbackModels` (the gateway refuses `fallbacks`, `pi-model-config.ts:149-162`).
- `cost` holds the agreed price; it is absent when the SDK `pricing` is `null`.
- Comparing test (runner unit): for every SDK entry, the runner file has the entry under the Pi
  provider name, with equal base price, context window, reasoning and input; and the reverse.

### Claude catalog field: `resolved_id`

`claude_models.curated.json` entries for a tier alias gain `"resolved_id": "claude-fable-5-2"`: the
concrete model the alias runs in the pinned Claude Code build. `default` has none.
`ModelCatalogEntry.resolved_id: Optional[str]`. Readers: tracing `MODEL_ALIASES`, the snapshot
grep test, and the real-run check.

### Generator command

```bash
uv run .agents/skills/sync-model-catalog/generate_pi_catalog.py \
  [--pi-ai-version 1.7.0] [--changes-out <file.json>]
```

Default version: npm `dist-tags.latest`. It downloads the tarball from the npm registry, checks
`integrity`, reads the data files, fetches the three price sources, and writes both catalog files.
`--changes-out` writes added, removed and changed ids, price changes, models with no agreed price,
models whose agreed price differs from Pi's, and `installed_pi_price_differences`: each model the
installed Pi (the version in `services/runner/package.json`) carries at a different base price
than the catalog. It replaces `generate_pi_models.mjs`.

### Real-run check command

```bash
export AGENTA_BASE=... AGENTA_PROJECT_ID=... AGENTA_API_KEY=...
uv run .agents/skills/sync-model-catalog/check_model_runs.py \
  --case pi_core,gemini,gemini/gemini-4-neon,direct \
  --case pi_core,gemini,gemini/gemini-4-neon,gateway \
  --case pi_core,agenta,google/gemini-4-neon,builtin \
  --case claude,anthropic,fable,subscription \
  --out <run dir>
```

`--case` is `harness,provider,model,route` and repeats. Output: a table on stdout, the same table
in `<run dir>/results.md`, and `<run dir>/results.json`:

```json
{
  "schema_version": 1,
  "started_at": "2026-12-02T06:10:00Z",
  "cases": [
    {
      "case": { "harness": "pi_core", "provider": "gemini", "model": "gemini/gemini-4-neon", "route": "direct" },
      "status": "pass",
      "checks": { "answered": true, "tool_call": true, "model_matches": true, "run_cost_set": true, "catalog_price_set": true, "catalog_context_window_set": true },
      "observed": { "selected_model": "google/gemini-4-neon", "model_substituted": false, "answered_model": "gemini-4-neon", "cost_usd": 0.0021, "context_window": 1048576 },
      "evidence": { "session_ids": ["..."], "trace_ids": ["..."] },
      "reason": null,
      "duration_seconds": 14.2
    }
  ]
}
```

`status` is `pass`, `fail`, `no_credit` or `not_run`. `no_credit`: the error text matches
`out_of_credit()`; the table shows "key has no credit" and the model is not counted as broken.
`not_run`: a precondition is missing (no key for the route, no subscription login); `reason`
names it. Exit code 1 when any case is `fail`, else 0.

### Cost check command

```bash
cd api && uv run --no-sync python ../.agents/skills/sync-model-catalog/check_rate_card.py --out <file.json>
```

For each `VENDOR_TOKEN_RATES` model it computes the vendor price from models.dev v2 for each day from
today to today + 30, and compares it with the row in effect that day. Findings: `below_cost`
(billed below vendor x `VENDOR_MARKUP` today), `below_cost_soon` (with the first date in the next 30 days),
`vendor_changed` (vendor price differs from the row's `vendor_rates`). A small table in the script
maps each rate card model to its models.dev entry.

### Daily state and report

Directory: `$AGENTA_MODEL_SYNC_HOME`, default `~/agenta-model-sync/`, outside the repository.

`state.json`:

```json
{
  "schema_version": 1,
  "last_run": { "date": "2026-12-02", "outcome": "pr_opened", "report": "runs/2026-12-02/report.md" },
  "pull_requests": {
    "catalog": { "number": 0, "branch": "chore/model-catalog-2026-12-02", "base": "release/v0.132.1" },
    "rate_card": null
  },
  "versions_seen": { "pi_coding_agent": "1.7.0", "pi_acp": "0.0.35", "claude_agent_acp": "0.113.0", "codex_acp": "2.12.1", "openai_codex": "0.172.0" },
  "owner_items": [
    { "kind": "no_credit", "subject": "gemini key of the dev stack", "first_seen": "2026-12-02", "reported_on": "2026-12-02" }
  ]
}
```

`runs/<date>/report.json` (the same content as `report.md`, which is the session's last message):

```json
{
  "schema_version": 1,
  "date": "2026-12-02",
  "outcome": "no_change",
  "pull_requests": [],
  "changes": { "models_added": 0, "models_removed": 0, "prices_changed": 0, "recommended_changed": 0, "harness_updates": [] },
  "run_check": { "pass": 0, "fail": 0, "no_credit": 0, "not_run": 0 },
  "installed_pi_price_differences": [
    { "model": "gemini/gemini-4-argon", "installed_pi_version": "1.5.2", "installed_input_per_mtok": 2, "catalog_input_per_mtok": 4 }
  ],
  "owner_items": [],
  "errors": []
}
```

`outcome` is `no_change`, `pr_opened`, `pr_updated` or `error`.

## Decisions made by the orchestrator

The owner's product decisions are final. These choices were open; each is the simplest one that
fits his decisions.

1. Newest Pi list from the npm package, not pi.dev (D1). Reason: a versioned input that a reviewer
   can reproduce; the lag is a few days.
2. A model the installed Pi bundles keeps Pi's own definition; a run price that differs from the picker is a
   row in the daily report (D3). Reason: the owner decided that the runner adds what the installed
   Pi lacks, and replacing Pi's definitions can downgrade them.
3. No hand additions for models outside Pi's npm release. Reason: the owner decided that the
   catalog follows the newest Pi list; a second path brings back the hand table. Cost: a model
   that is not yet in Pi's npm release cannot be offered on the Pi harness until Pi releases it,
   which the research measured as a few days (GPT-6.2: 3 days).
4. No shown price when sources disagree (D5). Reason: the owner wants every price change approved;
   no price is safer than a single unchecked source.
5. The API image pins LiteLLM's bundled price file; the services container does not change (D6).
   Reason: tracing prices then change only by approved pull requests, and prompts keep their
   behavior.
6. Rate card rows start at 00:00 UTC, store only the vendor price, and derive the billed price
   (D7). Reason: billing a known increase early is safe, billing it late is a loss that is never
   recovered, and one stored amount per field cannot drift from the 1.05 rule.
7. The `direct` route of the real-run check uses a key in the runner's environment (D8). Reason:
   the dev stack runs with the gateway on, and this takes the same runner path as a vault key with
   the gateway off.
8. A separate rate card pull request (D9). Reason: a billing fix must not wait for a harness
   update.
9. The state file lives outside the repository. Reason: it is per operator and changes daily.
10. Draft descriptions and ratings are marked in the pull request table, not in the data files.
    Reason: no new field that the product would have to ignore.

## Risks / Trade-offs

- **Entries from a newer Pi (D3).** An entry for a model the installed Pi lacks can carry `compat`
  flags that the installed Pi does not know. A2's real run of such a model checks that the run
  works; a new `api` value is refused before it is written.
- **Run price differs from the picker for models the installed Pi bundles (D3).** Until Pi is updated, a run
  of a model Pi already has uses Pi's bundled price. The daily report lists each such model.
- **Agreement leaves new models without a price.** A model that only Pi lists shows no price for a
  day or two. The daily report lists them.
- **Bundled LiteLLM map is old.** The locked LiteLLM (1.101.3) lacks recent models. The catalog
  prices fill that gap for agent models; prompt app spans of models in neither source show no
  cost until a LiteLLM bump.
- **The real-run check spends money.** About $0.05 to $1 per model, harness and route (an
  estimate from token counts, not measured). The check runs only for changed models.
- **Dev stack drift.** The real-run check tests what the dev stack runs. A5 deploys the branch
  before the check, so a harness update is tested in the image that ships.
- **Rate card before 2027-01-01.** A4.1 must ship in a release before 2027-01-01, or the Flash
  increase needs a deploy on that day.

## Migration

None. Generated files are regenerated, removed lists are deleted, and no stored data changes.
