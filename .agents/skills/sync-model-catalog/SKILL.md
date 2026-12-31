---
name: sync-model-catalog
description: Refresh Agenta's harness catalogs, provider model lists, recommended defaults, prices, and provider-supplied display names. Use for new OpenAI, Anthropic, Codex, Pi, or OpenRouter models, before releases that need current model choices, and when a session is asked to "Run the daily job of the sync-model-catalog skill."
allowed-tools: Read, Edit, Write, Grep, Glob, Bash, WebSearch, WebFetch
user-invocable: true
---

# Sync model catalog

Keeps the agent model catalog honest. The catalog is the curated decoration over each harness's
accepted model set: clean labels, few-word taglines, one-sentence descriptions, real pricing, and
1-5 ratings, keyed by the id the harness accepts. It is published additively next to the ids-only
`models` map on the harness capability record (`capabilities.py`).

Design and rationale:
`docs/design/agent-workflows/projects/model-catalog-schema/{design.md,plan.md}`.

## What it owns

Four JSON data files under `sdks/python/agenta/sdk/agents/data/`, loaded by
`sdks/python/agenta/sdk/agents/model_catalog.py`:

- `pi_models.generated.json` — machine-generated from the newest pi-ai on npm. Objective facts
  only (name / pricing / context_window / modalities / reasoning), `source: "pi_generated"`.
  **Never hand-edit.**
- `pi_models.curated.json` — human overlay for the generated file (id -> `{label?, tagline?,
  description?, ratings?}`), merged onto the generated facts at load. Survives regeneration.
- `claude_models.curated.json` — hand-curated Claude alias entries (facts + judgments),
  `source: "curated"`.
- `codex_models.curated.json` — hand-curated Codex entries (facts + judgments),
  `source: "curated"`.

The same generator writes `services/runner/config/pi-models.generated.json`, Pi's own
`models.json` entries for the same models. The runner registers an entry from it when the
installed Pi lacks the model.

It also updates the accepted subscription model ids and recommended provider defaults in
`capabilities.py`, plus the canonical API-key provider list in `sdk/utils/assets.py`.

## Refresh workflow

### 0. Check the harness pins first

A harness offers only the models its pinned build knows. A catalog entry for a model the pinned
build does not offer publishes a picker option that fails at run time. So before you edit any
catalog, compare each pin with the latest release:

```bash
cd services/runner
grep -E '"@earendil-works/pi-coding-agent"|"@agentclientprotocol/(claude-agent-acp|codex-acp)"|"@openai/codex"' package.json
for p in @earendil-works/pi-coding-agent @agentclientprotocol/claude-agent-acp \
         @agentclientprotocol/codex-acp @openai/codex; do echo "$p $(npm view $p version)"; done
```

Then see which models each build offers, pinned and latest:

- Pi: the catalog already follows the newest pi-ai (job 1). The installed Pi only decides which
  models the runner registers from its file, so a Pi bump is not needed for a new model.
- Claude: `node probe_claude_models.mjs <claude-agent-sdk>/sdk.mjs` lists the models a Claude Agent
  SDK build offers, with the local Claude login. The pinned copy is the one claude-agent-acp
  bundles (`services/runner/node_modules/.pnpm/@anthropic-ai+claude-agent-sdk@*`). For the latest
  copy, `npm i @anthropic-ai/claude-agent-sdk@latest` in a scratch folder.
- Codex: `python codex_bundled_models.py <codex binary>` reads the model presets inside a Codex
  build without running it (get the binary with `npm pack @openai/codex@<version>-linux-x64`).
  Do not run a downloaded Codex binary with the user's ChatGPT login.

When the new models need a newer build, the version bump is part of the job. Bump each harness on
its own branch so each can be tested and rolled back alone, and put the catalog change for that
harness in the same branch. Earlier examples: `git show 9e20fc4c5c` (Pi), `git show acba5707b1`
(Codex). Read "Harness bumps change the Daytona snapshot" below before you start.

Also check open PRs that touch the catalog files (`gh pr list --search "model"`), and leave the
lines they change alone.

### 1. Regenerate the Pi files from the newest pi-ai

```bash
# From the repo root. Default version: npm `latest`.
uv run .agents/skills/sync-model-catalog/generate_pi_catalog.py \
  [--pi-ai-version 1.7.0] [--changes-out <file.json>]
```

The generator downloads the `@earendil-works/pi-ai` tarball from npm, checks its `integrity`
hash, and reads only the data files `dist/providers/data/*.json` and `.manifest.json`. It runs no
package code. It keeps the `chat` entries of the providers Agenta reaches (the vault-mapped
providers plus `openai-codex`), maps Pi's provider names to Agenta's (`google`->`gemini`,
`together`->`together_ai`), and writes both files. Each file records the package, version,
integrity hash and manifest date in `_generator.sources.pi_ai`. When the models of both files
equal the committed files, nothing is written.

`--changes-out` writes the added, removed and changed ids, the price changes, the overlay keys
whose model left the catalog, and `installed_pi_price_differences`: each model the installed Pi
(the `pi-coding-agent-pi-ai` version in `services/runner/package.json`) carries at another base
price than the catalog. The installed Pi keeps its own definition of a model it has, so such a run
is priced at the installed Pi's price until a Pi bump.

After a run:

- Remove the overlay keys the summary lists under `overlay_ids_not_in_catalog`, and name them in
  the pull request.
- Check that every `PROVIDER_DEFAULT_MODELS` id is still in the catalog
  (`test_curated_default_models_exist_in_the_pinned_pi_catalog`).
- Run the runner unit tests. One test compares the runner file with the SDK file; another loads
  each entry the runner would register into the installed Pi's own `models.json` reader.

A model that the newest pi-ai no longer lists stays in both files as a retired entry, with its
last facts and `retired: {since, catalog_pi_ai_version}` in the SDK file (the version of the
catalog that last listed it). No picker offers it and it
is never a default, but a saved agent that names it still runs (the runner registers it when the
installed Pi lacks it) and tracing keeps its price. The generator keeps the first `retired` record
on later runs, and a model that pi-ai lists again becomes a normal entry (`--changes-out` lists
both: `retired` and `relisted`). A retired entry keeps its stored price, so a `HELD_PRICES` entry
for it has no further effect; remove it.

`HELD_PRICES` in the generator keeps a model at a reviewed price when the upstream value is wrong,
with the reason. Check each held entry on every run, and remove it once the upstream price is
right. `test_generate_pi_catalog.py` beside the generator checks that a held price survives.

There is no hand path for a model that is not in Pi's npm release. Wait for the Pi release that
lists it.

### 2. Sync Claude to the live accepted set (needs a running runner)

`claude_models.curated.json` must cover the stable request values the Claude picker can send.
Probe live sessions by reading the model config options (the same `getConfigOptions` call
`allowedModels` uses in `services/runner/src/engines/sandbox_agent/model.ts`), but do not copy one
session's set blindly. Account entitlements and promotions can add or remove context-hinted variants
such as `claude-fable-5-1[1m]` while keeping the same model family.

Publish the values that every session shape lists. claude-agent-acp 0.119.2 lists the tier
aliases `default`, `opus`, `fable`, `sonnet` and `haiku` for both an API key and a subscription
login, and a subscription login can also list older concrete ids (`claude-fable-5-1`,
`claude-haiku-4-5-20251001`). Neither lists the current concrete ids (`claude-fable-5-2`,
`claude-haiku-5-5`), so the catalog publishes the tier aliases and records the model each one
runs as `resolved_id`. API tracing prices alias runs by `resolved_id`, and
`test_build_snapshot.py` fails until the Claude binary check in `build_snapshot.py` greps the same
ids. The runner widens a bare alias to a `[1m]` option when that is the only variant on
offer, and runs a concrete id the build does not list on its tier alias (`CLAUDE_TIER_ALIASES` in
`services/runner/src/engines/sandbox_agent/model.ts`, mirrored by `MODEL_ID_ALIASES`). Do not
publish a value one shape lacks; it fails at run time with `ModelNotSettableError`, because the
daemon refuses a value the model option does not list before it reaches the adapter.

To probe without a runner, start the adapter over stdio, send `initialize` and `session/new`, and
read the `model` config option. Run it with a clean env (`env -i HOME=$HOME PATH=$PATH`) so an
outer Claude Code session's variables do not change the listed set. A placeholder
`ANTHROPIC_API_KEY` with an empty `HOME` gives the API-key shape, since the list is built
locally. Requires an authenticated Claude login for the subscription shape, so this is a
manual/periodic step, not a CI gate.

Without a running runner, `probe_claude_models.mjs` (job 0) shows which models the pinned build
offers. Its `value` column holds the SDK's names. claude-agent-acp 0.119.2 lists the tier aliases
under those same names, but an adapter build can rename a value (for example to a concrete id such
as `claude-fable-5-2`), so read the claude-agent-acp source for the exact values the picker sends.

### 3. Refresh curated metadata from current public sources (before a release / on demand)

Labels, descriptions, and ratings state a model's *current* standing, which a language model's
training data gets wrong (the Anthropic frontier is Fable 5, above Opus, as of mid-2026). Look up the
current lineup, pricing, and relative standing from the vendor's pages and announcements (WebSearch +
WebFetch), then propose updated descriptions and ratings for a human to confirm. Never write a rating
from memory. A model with a description also needs a `tagline`: a few words (at most 32 characters)
taken from that description, shown as the model menu row's second line. A model with no curated
tagline gets one in the frontend, written from its facts in the user's language; curate one only
when the facts say too little. Validate the 1-5 range and flag any entry whose facts you could not verify. Ratings:
higher is better on every axis; `cost` is cost-efficiency (5 = cheapest).

### 4. Refresh Codex and OpenAI

Use OpenAI's official model pages for the current general-purpose lineup, ids, pricing, context,
and recommended starting models. Add a new model to `supported_llm_models["openai"]` and
`PROVIDER_DEFAULT_MODELS["openai"]` only when the official page identifies it as a current
general-purpose model.

For Codex subscription models, confirm the model is accepted by the pinned Codex app-server or a
live authenticated session. `codex_bundled_models.py` (job 0) lists the pinned build's presets;
publish the `list` ones in priority order. Their `context_window` is a Codex default, not the
model's limit, so take the catalog's context window from OpenAI's model page. Check the
`@openai/codex` range that codex-acp declares: on a 0.x version, `^0.170.0` stops below 0.171.0.
Add it to `codex_models.curated.json`; `CODEX_MODELS` reads that file. For Pi's
ChatGPT subscription path, make `PI_SUBSCRIPTION_MODELS["openai-codex"]` match the catalog's
`openai-codex` ids after one turn per new id on a ChatGPT login. A local subscription run writes
no `models.json`, so there a model the installed Pi lacks needs the Pi update.

### 5. Refresh Anthropic API models

Use `GET https://api.anthropic.com/v1/models` with the user's key when available. The response is
newest-first and supplies `id`, `display_name`, capabilities, and token limits. Cross-check the
official models overview and deprecation page before changing recommendations or removing an id.
Keep the current four product tiers in `PROVIDER_DEFAULT_MODELS["anthropic"]`; do not remove a
deprecated model from the canonical list until Anthropic marks it retired.

### 6. Refresh recommended models by rule

Run, after job 1:

```bash
uv run .agents/skills/sync-model-catalog/audit_provider_models.py --out proposal.json
```

The script proposes `PROVIDER_DEFAULT_MODELS` for OpenRouter, Anthropic, OpenAI and Google, and
the `supported_llm_models` changes, by the rules in its docstring. For OpenRouter it calls the
public `GET /api/v1/models` with `sort=most-popular`, `supported_parameters=tools`, and
`output_modalities=text`, and takes the first 10 non-free results the catalog lists, for both
lists. The order of the recommended list follows the stable-order rule below, not the response
order. The endpoint's `name` field is the human-readable label. Anthropic needs
`AGENTA_MODEL_CHECK_ANTHROPIC_API_KEY`. Write the proposal with `--apply` (`daily.md`, step 4);
never edit the lists by hand.

The ranking changes with usage, so the script keeps the order stable: the first model stays
first while it is among the 3 most used non-free models that the catalog lists, else the most
used of those is first, and the others keep
their order while the same 10 models lead. Review
removals because a saved connection may still use a model that fell out of the top 10. The
daily job applies the proposal and lists every removed id in its pull request for the owner's
approval (`--changes-out` writes them); by hand, read the `current` and `proposed` lists of
the proposal before `--apply`.
After `--apply`, add every id that left `supported_llm_models` to `retired_llm_models` in
`assets.py`, and take it out when it is listed again, so that saved prompts still find their key.
The script does not write that list, so it is the one list to edit by hand.
When `test_a_retired_model_does_not_hide_the_provider_of_an_offered_one` fails, another provider
offers the same model name: leave that id out and name it in the pull request.

### 7. Preserve provider display names

Provider probes keep ids in `DiscoveryResult.models` for compatibility and return names in
`DiscoveryResult.model_names`. OpenRouter supplies `name`; Anthropic supplies `display_name`;
Gemini supplies `displayName`. Save selected names in each model's existing `extras.name` field so
the settings list and model picker still show the friendly name after reload. OpenAI's Models API
supplies ids only, so its friendly names come from the curated catalog.

## Daily job

A scheduled session runs the fixed jobs once a day and opens at most one catalog pull request
and one rate card pull request. The procedure, the state file, the pull request template, the
stop rules and the cost limit are in [daily.md](daily.md). A harness update inside that job
follows [harness-update.md](harness-update.md). The scripts it adds:

- `check_harness_versions.py`: pinned harness versions against npm `latest`, the models a
  newer build adds, and updates an open pull request already makes.
- `daily_state.py`: the state file, the report, and the env file check.
- `pi_dropped_models.py`: the models a newer pi-ai no longer lists.
- `services/runner/scripts/cut-pi-cost-patch-fixtures.ts`: the cost patch test fixtures, cut from
  the installed Pi.

Unit tests of the scripts:
`uv run --with pytest pytest .agents/skills/sync-model-catalog/test_audit_provider_models.py .agents/skills/sync-model-catalog/test_check_harness_versions.py .agents/skills/sync-model-catalog/test_daily_state.py .agents/skills/sync-model-catalog/test_pi_dropped_models.py`.

## Validate

The pydantic loader enforces the schema (including the 1-5 rating range) on load, and the unit test
locks coverage and the overlay merge:

```bash
cd sdks/python && uv run --no-sync python -m pytest \
  oss/tests/pytest/unit/agents/connections/test_model_catalog.py -q
```

A malformed data file fails loud there, and at import of `capabilities.py` and of the API's
tracing price module.

## Check models with real runs

A catalog entry is right only when a real agent run of that model works. `check_model_runs.py`
sends real runs to a deployment and checks each model on one harness and one route:

```bash
export AGENTA_BASE=http://localhost  AGENTA_PROJECT_ID=...  AGENTA_API_KEY=...
uv run .agents/skills/sync-model-catalog/check_model_runs.py \
  --case pi_core,gemini,gemini/gemini-3.8-flash,gateway \
  --case claude,anthropic,haiku,gateway \
  --case codex,openai,gpt-5.6-luna,gateway \
  --case pi_core,agenta,google/gemini-3.8-flash,builtin \
  --case claude,anthropic,sonnet,subscription \
  --out ./model-runs
```

`--case` is `harness,provider,model,route[,connection]`. Harness is `pi_core`, `claude` or
`codex`. The command sends no run when one of the three variables is missing.

| Route | What the run uses |
| --- | --- |
| `direct` | The runner's own environment key, and no Agenta credential. It is not the user's vault key with the gateway off. When the runner has no key for the provider, the case is `not_run` with reason "runner has no key for <provider>". |
| `gateway` | The project's vault key for the provider, or the named connection in the fifth field (for example a Bedrock connection). The deployment must run with the gateway on. |
| `builtin` | The built-in `agenta` connection (Agenta's Vertex account). Pi only. |
| `subscription` | The login mounted on the runner: Pi with provider `openai-codex`, Codex with the ChatGPT login, Claude with the Claude login. Start it with the `subscription-sidecar` skill. |

Each case runs the release gate's `chat` and `tool` journeys (two runs), reads the runs' spans,
and reads the model's entry from `GET /workflows/catalog/harnesses/`. Six checks:

- `answered`: the run finishes and answers PONG.
- `tool_call`: a real bash call runs, proven by a token only the shell can print.
- `model_matches`: the runner did not run another model (`agenta.model.substituted` on the span),
  and the provider's response model, when reported, equals the requested id without its provider
  prefix (for a Claude alias, the catalog's `resolved_id`). A Claude concrete id that the build
  runs on its tier alias fails here. So does a run whose spans do not carry the flag: the
  check needs a runner that records the selected model.
- `run_cost_set`: the run's span cost is above zero. `not_reported` when the harness reports no
  cost, or the model runs on a custom connection (not priced).
- `catalog_price_set`, `catalog_context_window_set`: the catalog entry has both. Not applicable
  to a custom connection.

The status of a case is `pass`, `fail`, `no_credit` (the provider refused for credit: "key has no
credit", not a broken model) or `not_run` (the route is not set up on the deployment, no
subscription login, or a route the harness cannot use). Output: a table on stdout, the same table
in `<out>/results.md`, and `<out>/results.json`. Exit code 1 when any case is `fail`.

Unit tests: `uv run --with pytest --with httpx pytest .agents/skills/sync-model-catalog/test_check_model_runs.py`.

## Harness bumps change the Daytona snapshot

A bump of a pinned harness version (Pi, Pi ACP, Codex ACP, Claude ACP) changes a Daytona snapshot
build input. `services/runner/package.json` holds the versions; `tests/unit/harness-pins.test.ts`
fails until the Dockerfiles, `build_snapshot.py` and `daytona.ts` agree with it. In the same commit, bump `services/runner/config/sandbox-recipe.json` `version`,
regenerate `services/runner/images/sandbox/daytona/sandbox-recipe-fingerprint.json`, and run the
fingerprint test (steps in that folder's `README.md`, "Recipe version"). The new version is a new
snapshot name, which must be built in every Daytona account before the runner that asks for it
deploys.

When several harness bumps go out in one release, they all edit that same `version` line. Land
them one after another, and give the release one snapshot version: the second branch rebases on
the first and regenerates the fingerprint instead of bumping the version again.

## When to run

- Job 0 every time, before any other job.
- Job 1 when npm has a newer `@earendil-works/pi-ai` than the files record.
- Jobs 2 and 3 before a release or on demand (need a live session and a web lookup).
- Jobs 4 and 5 when OpenAI or Anthropic announce a model or deprecation.
- Job 6 weekly or before a release; it is safe to run without a credential.
- The real-run check for each added or changed model, on a deployment that runs the branch.

The skill writes files and a proposal; a human reviews the curated changes and commits.
