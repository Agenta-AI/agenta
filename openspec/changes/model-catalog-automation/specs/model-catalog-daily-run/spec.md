## ADDED Requirements

### Requirement: The daily run follows the sync-model-catalog skill

The `sync-model-catalog` skill SHALL have a daily section that a session starts with the prompt "Run the daily job of the sync-model-catalog skill.", that reads and writes the state file, and that ends with the report as its last message.

#### Scenario: The first step
- **WHEN** a session starts the daily job
- **THEN** it reads `$AGENTA_MODEL_SYNC_HOME/state.json` (default `~/agenta-model-sync/`) before any other step, and creates it when it is absent

### Requirement: Fixed steps run as scripts

The daily run SHALL run `generate_pi_catalog.py`, `audit_provider_models.py`, `check_harness_versions.py`, `check_rate_card.py` and `check_model_runs.py` for the fixed steps, and SHALL use judgment only to write descriptions and 1 to 5 ratings and to place a model family the tier table does not know.

#### Scenario: Two runs on the same inputs
- **WHEN** two runs read the same npm versions, price sources and provider lists
- **THEN** they produce the same file changes, except descriptions and ratings

#### Scenario: Draft text
- **WHEN** the session writes a description or rating
- **THEN** the pull request table marks it as a draft

### Requirement: Recommended models follow the rules

The daily run SHALL propose `PROVIDER_DEFAULT_MODELS` for Anthropic, OpenRouter, OpenAI and Google by the rules in the design, and SHALL leave the other providers' defaults unchanged.

#### Scenario: A preview model
- **WHEN** the newest Google model of a tier has status preview
- **THEN** the proposal keeps the newest stable model of that tier

#### Scenario: OpenRouter usage changes
- **WHEN** the OpenRouter top 10 tool models change order
- **THEN** the proposal uses the new order for both `supported_llm_models["openrouter"]` and `PROVIDER_DEFAULT_MODELS["openrouter"]`

### Requirement: A harness update is part of the run when a model needs it

When a model that the rules recommend needs a newer Pi, Claude adapter or Codex version, the daily run SHALL update that harness in the same pull request: the version, the lockfile, the pnpm patch, the Docker files, the Daytona recipe version and fingerprint, and SHALL run the real-run check on that build.

#### Scenario: A new Codex model
- **WHEN** `codex_bundled_models.py` shows a new model only in codex-acp 2.12.1
- **THEN** the pull request updates codex-acp in every pinned place, bumps `sandbox-recipe.json`, and its real-run table has a Codex row for the model

### Requirement: The real-run check runs on a dev stack for changed models

The daily run SHALL deploy its branch to a local dev stack and run `check_model_runs.py` for each added or newly recommended model, on each harness that offers it and each route that serves it.

#### Scenario: A new builtin Gemini model
- **WHEN** the run adds a Gemini model that is also in `AGENTA_MODELS`
- **THEN** the check has Pi cases on routes `direct`, `gateway` and `builtin`

#### Scenario: A key without credit
- **WHEN** a case is `no_credit`
- **THEN** the report lists the key under owner items, and the model is not marked broken

### Requirement: At most one open catalog pull request

The daily run SHALL keep at most one open catalog pull request against the newest `release/v*` branch, SHALL add to it while it is open, SHALL open a separate rate card pull request only when the cost check reports a finding, and SHALL never merge.

#### Scenario: Yesterday's pull request is still open
- **WHEN** the state file names an open catalog pull request, and the run has new commits for it
- **THEN** the run merges the release branch into that branch, pushes the new commits, and opens no second catalog pull request

#### Scenario: Yesterday's pull request is open and nothing changed
- **WHEN** the state file names an open catalog pull request and nothing changed
- **THEN** the run pushes nothing to that branch, even when the release branch has new commits, and reports outcome `no_change`

#### Scenario: A billing gap
- **WHEN** the cost check reports `below_cost_soon` dated 2027-01-01
- **THEN** the run opens a rate card pull request with the new row, the vendor price, the test amounts and the docs table

### Requirement: Nothing changed means no pull request

When the generated files are equal, the rules propose no change, no harness update is needed and the cost check has no findings, the daily run SHALL open no pull request and SHALL report outcome `no_change`.

#### Scenario: A quiet day
- **WHEN** nothing changed
- **THEN** no branch is pushed, `report.json` has `outcome` `no_change`, and `state.json` records the run

### Requirement: Installed Pi price differences are reported, not overridden

The daily report SHALL list one row per model that the installed Pi carries at a base price different from the catalog, and the run SHALL NOT change the runner to override Pi's price.

#### Scenario: Gemini 4 Argon on Pi 1.5.2
- **WHEN** the installed Pi prices Gemini 4 Argon input at $2 and the catalog at $4
- **THEN** `report.json` `installed_pi_price_differences` has a row for `gemini/gemini-4-argon` with both prices, and `report.md` shows it

### Requirement: The report and state are machine readable

Each run SHALL write `runs/<date>/report.md` and `runs/<date>/report.json` in the documented shape, and SHALL update `state.json` with the run, the open pull requests, the harness versions seen and the open owner items.

#### Scenario: The orchestrator reads a run
- **WHEN** the orchestrator reads `state.json` after a run
- **THEN** `last_run.report` points to that day's report, and `last_run.outcome` is one of `no_change`, `pr_opened`, `pr_updated` or `error`

#### Scenario: An item is reported once
- **WHEN** a key without credit was reported yesterday and is still without credit
- **THEN** the item stays in `owner_items` with its first date, and the report lists it again
