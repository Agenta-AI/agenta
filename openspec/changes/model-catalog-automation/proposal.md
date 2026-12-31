# Keep model lists and prices current automatically

Status: proposal, not implemented. Program "Model catalog automation and gateway on by default",
automation track. Owner decisions of 2026-12-01 are final. Code facts are read on
`origin/release/v0.132.1` at `e0b6ee3a2e`.

## Why

A new model reaches Agenta users late, and sometimes it reaches them broken.

- Each model fact is copied by hand into many files. In the 10 weeks to 2026-11-30, about 25 pull
  requests changed model lists or harness versions, and 9 of them repaired a gap that an earlier
  one left (a list updated in one file and not in its copy, a missed snapshot recipe bump, a model
  that ran with no price).
- The Agenta catalog follows the installed Pi version (1.5.2). Pi 1.7.0 is on npm and already
  carries every model that the runner adds by hand today.
- When the installed Pi does not know a model, the runner registers it with the id only on the
  custom-provider and gateway routes. Pi then assumes price 0, no reasoning, a 128K context window
  and text input.
- Agenta keeps eight price lists. Production tracing takes LiteLLM's price file from GitHub at
  each process start, with no review. The rate card has dated comments that nothing enforces;
  Gemini 4 Argon and Carbon are billed below cost from 2026-12-01 until PR 8761 ships.

## What Changes

The work has six milestones. Each ships on its own pull request.

- **A1 One place for model facts.** The SDK catalog files hold id, name, price, context window and
  reasoning support. Every other copy reads them or is held equal to them by a test: the Codex
  model list and its test copy, the Claude short names and their copies, the tracing price
  additions, the default model id, and the pinned harness versions.
- **A2 The catalog follows the newest Pi list.** One generator reads the newest
  `@earendil-works/pi-ai` package on npm and writes the SDK catalog file and a runner data file.
  For a model the installed Pi lacks, the runner writes the model's full facts into Pi's
  `models.json`, also on the custom-provider and gateway routes; a model Pi bundles keeps Pi's own
  definition. The curated `additions` list
  and `PI_MODELS_AHEAD_OF_CATALOG` are removed.
- **A3 A real-run check.** One command sends one real agent run per model, harness and route, and
  asserts that the run answers, a tool call works, the model that answered is the model asked
  for, and the price and context window are set. A key without credit is reported as such.
- **A4 Prices.** Shown prices come from models.dev v2, LiteLLM and OpenRouter, and a price is
  accepted only when two of them agree. The API stops downloading LiteLLM's price file at start.
  Rate card rows get a start date (`effective_from`) and the vendor price they come from. A daily
  cost check and two new tests keep billed prices at or above vendor cost times 1.05.
- **A5 The daily skill.** `sync-model-catalog` gains a daily run: fixed steps are scripts, and
  judgment is used only for descriptions and 1 to 5 ratings. The run opens at most one catalog
  pull request against the open release branch, and a separate rate card pull request only when
  the cost check finds a gap. It never merges.
- **A6 Operation.** The skill gives the orchestrator one entry prompt, a state file and an exit
  report, so a scheduled session can run it about every 24 hours.

Every price change, shown or billed, waits for the owner's approval in a pull request.

## Capabilities

### New Capabilities

- `model-facts`: where each model fact lives and how every copy stays equal to it.
- `pi-model-registration`: the contract between the SDK catalog and the runner for models in
  Pi's `models.json`.
- `model-run-check`: the real-run check command, its routes and its output.
- `model-prices`: shown prices from agreeing sources, dated rate card rows, the cost check.
- `model-catalog-daily-run`: the daily session's steps, pull requests, report and state file.

### Modified Capabilities

None. No baseline spec in `openspec/specs/` covers model catalogs or prices.

## Impact

- SDK: `sdks/python/agenta/sdk/agents/model_catalog.py`, `capabilities.py`, `data/*.json`,
  `sdks/python/agenta/sdk/utils/types.py`.
- Runner: `services/runner/src/engines/sandbox_agent/pi-model-config.ts`, a new generated file
  `services/runner/config/pi-models.generated.json`, the Claude path in `src/tracing/otel.ts`,
  new unit tests.
- API: `api/oss/src/core/tracing/utils/pricing.py`, `api/oss/src/core/secrets/enums.py`,
  `api/ee/src/core/measurements/rate_card.py` and `charges.py`, `api/docker/Dockerfile.gh` and
  `Dockerfile.dev`.
- Web: one literal in
  `web/packages/agenta-entity-ui/src/DrillInView/components/PlaygroundConfigSection/useModelConfigurePopover.tsx`.
- Skills: `.agents/skills/sync-model-catalog/` (new scripts, daily section);
  `.agents/skills/agent-release-gate/` is reused, not changed.
- Prompts: the classic prompt playground and the completion and chat apps keep their model lists.
  `sdks/python/agenta/sdk/utils/assets.py` changes only in a daily pull request that lists the
  change, never as a side effect of A1 to A4.
- Builds on PR 8761 (rate card at vendor price x 1.05), PR 8762 (the API reads the SDK's ChatGPT
  subscription list) and PR 8763 (the runner translates `gemini` and `together_ai` to Pi's
  provider names). These three are outside this change's tasks.
