## ADDED Requirements

### Requirement: The SDK catalog is the source of model facts

The SDK catalog files SHALL hold each model's id, name, price, context window, input types and reasoning support, and every other copy of these facts SHALL read the catalog or be held equal to it by a unit test.

#### Scenario: A catalog entry carries reasoning support
- **WHEN** the SDK loads `pi_models.generated.json`
- **THEN** each entry has a `reasoning` value taken from Pi's entry for that model

#### Scenario: A copy that differs fails a test
- **WHEN** a pull request changes a model fact in a copy and not in the catalog
- **THEN** a unit test of the SDK, the API or the runner fails and names the copy

### Requirement: Codex and Claude model lists come from their catalog files

`CODEX_MODELS` and `CLAUDE_MODEL_ALIASES` SHALL be the ids of `codex_models.curated.json` and `claude_models.curated.json`, in file order, and the API's Claude subscription model list SHALL read `CLAUDE_MODEL_ALIASES`.

#### Scenario: A Codex model is added in one place
- **WHEN** a pull request adds an entry to `codex_models.curated.json`
- **THEN** the Codex harness record in `GET /workflows/catalog/harnesses/` lists the new id with no other file changed

#### Scenario: The Claude subscription list follows the SDK
- **WHEN** `claude_models.curated.json` lists `default`, `sonnet`, `haiku`, `opus` and `fable`
- **THEN** `SUBSCRIPTION_PROVIDER_MODELS[CLAUDE]` equals that list

### Requirement: Each Claude short name records the model it runs

Each tier alias entry in `claude_models.curated.json` SHALL carry `resolved_id`, the concrete model id the pinned Claude Code build runs for that alias, and tracing aliases and the snapshot binary check SHALL use it.

#### Scenario: Tracing prices an alias run at its concrete model
- **WHEN** a span's model is `fable` and the `fable` entry has `resolved_id` `claude-fable-5-2`
- **THEN** tracing prices the span as `claude-fable-5-2`

#### Scenario: The snapshot check follows the catalog
- **WHEN** a pull request changes a `resolved_id` and not the model ids that `build_snapshot.py` checks in the Claude binary
- **THEN** a unit test fails

### Requirement: Tracing prices models LiteLLM lacks from the catalog

The API's tracing price lookup SHALL add a LiteLLM price entry, built from the catalog's price, for each catalog model whose LiteLLM key is missing, and SHALL keep no hand-written price list.

#### Scenario: A model only the catalog prices
- **WHEN** a span's model is `gpt-6.2-sol`, the bundled LiteLLM map lacks it, and the catalog prices `openai/gpt-6.2-sol`
- **THEN** the span cost uses the catalog's input, output, cache read and cache write prices

#### Scenario: LiteLLM keeps its own entries
- **WHEN** the bundled LiteLLM map already has a model's key
- **THEN** tracing uses LiteLLM's entry for that model

### Requirement: The default model id is written once per language

The SDK SHALL define the default model id in one constant used by every default model field, and the prompt fallback popover SHALL use the model field's schema default instead of a literal.

#### Scenario: A new default model changes one line
- **WHEN** `_DEFAULT_AGENT_MODEL` changes in `types.py`
- **THEN** `ModelConfig.model`, `AgLLM.model`, the model type's schema default and the agent default all change with it

#### Scenario: The fallback model draft
- **WHEN** a user adds a fallback model in the prompt configuration and the prompt has no model
- **THEN** the draft model is the model field's schema default

### Requirement: Pinned harness versions agree

A runner unit test SHALL fail when a harness version written in a Dockerfile, the Daytona snapshot recipe, the Daytona runtime probe or the Pi cost patch differs from `services/runner/package.json`.

#### Scenario: A Pi version written in one place only
- **WHEN** a pull request changes `@earendil-works/pi-coding-agent` in `package.json` and not `PINNED_PI_VERSION` in `daytona.ts`
- **THEN** the pins test fails and names `daytona.ts`

#### Scenario: A Codex adapter version in one Dockerfile only
- **WHEN** `Dockerfile.gh` installs codex-acp 2.12.1 and `package.json` `runtimeAgentPins` says 2.8.0
- **THEN** the pins test fails

### Requirement: Prompt model lists do not change with the agent catalog

Changes to the agent catalog files SHALL NOT change `supported_llm_models` or the prompt model field's choices and metadata.

#### Scenario: A catalog regeneration
- **WHEN** `pi_models.generated.json` is regenerated with new models
- **THEN** the classic prompt playground's model list is unchanged
