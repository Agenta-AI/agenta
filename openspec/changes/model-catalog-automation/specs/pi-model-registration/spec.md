## ADDED Requirements

### Requirement: The catalog follows Pi's newest npm release

One generator SHALL build `pi_models.generated.json` and `services/runner/config/pi-models.generated.json` from the `chat` entries of the newest `@earendil-works/pi-ai` on npm, for the providers Agenta reaches, and SHALL record the package version, integrity hash and catalog date.

#### Scenario: A model in the newest Pi and not in the installed Pi
- **WHEN** the installed Pi is 1.5.2 and npm `latest` is 1.7.0, which lists `google/gemini-4-neon`
- **THEN** the SDK catalog has `gemini/gemini-4-neon` and the runner file has `gemini-4-neon` under `google`

#### Scenario: The source is recorded
- **WHEN** the generator writes the files from 1.7.0
- **THEN** both files' `_generator.sources.pi_ai` name the package, version `1.7.0`, the npm integrity hash and the manifest `generatedAt`

#### Scenario: An unchanged list writes nothing
- **WHEN** the generator runs and the `models` content of both files is equal to the committed files
- **THEN** neither file changes

### Requirement: No hand-written model entries

The catalog SHALL hold no curated `additions`, and the runner SHALL hold no hand table of models newer than Pi. A model not yet in Pi's npm release cannot be offered on the Pi harness until Pi releases it, which the research measured as a few days.

#### Scenario: The removed lists
- **WHEN** A2 is merged
- **THEN** `pi_models.curated.json` has no `additions` key and `PI_MODELS_AHEAD_OF_CATALOG` does not exist

### Requirement: The runner and SDK files agree

A runner unit test SHALL fail when an SDK catalog entry and its runner file entry differ in base price, context window, reasoning or input types, or when an entry is in one file only.

#### Scenario: Provider names are translated
- **WHEN** the SDK file has `together_ai/moonshotai/Kimi-K3`
- **THEN** the test finds it under `together` in the runner file

#### Scenario: A price differs
- **WHEN** the runner file's `cost.input` for `google/gemini-4-argon` is 2 and the SDK price is 4
- **THEN** the test fails

### Requirement: A model the installed Pi lacks gets its full runner file entry

For a Pi run whose model the installed Pi lacks and the runner file lists under a Pi built-in provider, the runner SHALL write that entry, with price, context window, max output tokens, reasoning, input types, `compat` and `thinkingLevelMap`, to `models.json` under the Pi provider id.

#### Scenario: A Gemini model on the direct route
- **WHEN** a Pi run asks for `gemini/gemini-4-neon` with a Gemini key in the runner environment
- **THEN** `models.json` holds the `google` entry with cost, context window, max tokens, reasoning, input and compat, and the run selects `google/gemini-4-neon`

#### Scenario: A model the installed Pi already has
- **WHEN** a Pi run asks for `openai/gpt-6-luna`, which the installed Pi carries
- **THEN** the runner writes no entry for it, and Pi uses its own definition

#### Scenario: A model with no runner entry
- **WHEN** a Pi run asks for `openrouter/deepseek/deepseek-v4-flash:nitro`, which the runner file does not list
- **THEN** the runner registers it as today, from the routing variant base

### Requirement: An entry the installed Pi cannot speak is refused

When the installed Pi lacks the model and the runner file's entry uses an `api` that no model the installed Pi bundles uses, the runner SHALL stop the run with an error naming the model and the Pi version that lists it.

#### Scenario: A new API dialect
- **WHEN** the runner file lists a model with `api` `openai-decisions` and the installed Pi has no model on that API and lacks the model
- **THEN** the run fails before the harness starts, and the error names the model and the Pi version from the runner file's `_generator`

### Requirement: Custom-provider and gateway routes get catalog facts

When the runner writes a custom provider for a Pi run, the model entry SHALL carry the runner file entry's facts for that model, found under `google` for a Gemini-protocol gateway route and under the model's provider prefix otherwise.

#### Scenario: A builtin Gemini model
- **WHEN** a Pi run uses the builtin connection for `google/gemini-4-neon` with `protocol` `gemini`
- **THEN** the custom provider's model entry has the runner file's cost, context window, max tokens, input and compat, and no `reasoning` or `thinkingLevelMap`, so the gateway keeps setting the thinking level

#### Scenario: A custom endpoint model the catalog does not know
- **WHEN** a Pi run uses a custom OpenAI-compatible connection with the model `my-llama`
- **THEN** the model entry is `{ "id": "my-llama" }` as today

#### Scenario: Compat flags of another API
- **WHEN** the runner file entry uses `api` `google-generative-ai` and the custom provider speaks `openai-completions`
- **THEN** the model entry carries no `compat`

### Requirement: Local subscription runs keep the operator's Pi files

The runner SHALL NOT write `models.json` for a local Pi run that uses the operator's mounted subscription login.

#### Scenario: A local ChatGPT login run
- **WHEN** a local Pi run uses `openai-codex` with the mounted login
- **THEN** the runner writes no `models.json` and Pi uses its bundled facts
