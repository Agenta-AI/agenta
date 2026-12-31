## ADDED Requirements

### Requirement: One command checks a model on a harness and a route

`check_model_runs.py` SHALL accept repeated `--case harness,provider,model,route` arguments, with route `direct`, `gateway`, `builtin` or `subscription`, and SHALL send real agent runs for each case to the deployment named by `AGENTA_BASE`, `AGENTA_PROJECT_ID` and `AGENTA_API_KEY`.

#### Scenario: Missing deployment variables
- **WHEN** `AGENTA_BASE` is not set
- **THEN** the command exits with an error that names the missing variable and sends no run

#### Scenario: A route that does not fit the harness
- **WHEN** a case asks for `claude` on route `builtin`
- **THEN** the case is `not_run` with a reason, and the other cases run

### Requirement: Each case asserts six checks

For each case the command SHALL check that the run finishes and answers (`answered`), that a real tool call runs (`tool_call`), that the selected and answered model is the model asked for (`model_matches`), that the run's span cost is above zero when the harness reports a cost (`run_cost_set`), and that the catalog entry has a price above zero (`catalog_price_set`) and a context window (`catalog_context_window_set`).

#### Scenario: All checks pass
- **WHEN** a Pi run of `gemini/gemini-4-neon` on route `gateway` answers PONG, runs the bash call, selects `google/gemini-4-neon`, has `gen_ai.response.model` `gemini-4-neon` and a cost above zero, and its catalog entry has a price and a context window
- **THEN** the case status is `pass`

#### Scenario: Claude Code runs another model of the same tier
- **WHEN** a Claude run asks for `claude-fable-5-3` and `applyModel` selects the `fable` alias
- **THEN** the span's `agenta.model.substituted` is true, `model_matches` is false and the case status is `fail`

#### Scenario: A Gemini model under Pi's provider name
- **WHEN** a Pi run asks for `gemini/gemini-4-neon` and `applyModel` selects `google/gemini-4-neon`
- **THEN** `agenta.model.substituted` is false and `model_matches` is true

#### Scenario: A Claude alias with no reported response model
- **WHEN** a Claude run asks for `fable`, `applyModel` selects `fable` with no substitution, and the span has no `gen_ai.response.model`
- **THEN** `model_matches` is true and the table says "answered model not reported"

#### Scenario: A price of zero
- **WHEN** the harness reports a cost and the run's span cost is zero or absent
- **THEN** `run_cost_set` is false and the case status is `fail`

#### Scenario: A harness that reports no cost
- **WHEN** a Codex run answers and the harness reports no cost, so the span has no `gen_ai.usage.cost`
- **THEN** `run_cost_set` is `not_reported`, the table says "harness reports no cost", and the case status does not fail on this check

### Requirement: Runs record the model that was selected

The runner SHALL set `agenta.model.selected` on each sandbox-agent LLM span to the model id that `applyModel` selected, and `agenta.model.substituted` to whether that model is a different model from the id the runner asked for, where a provider spelling change alone is not a different model.

#### Scenario: A concrete id the build does not list
- **WHEN** a Claude run asks for `claude-fable-5-3` and `applyModel` selects `fable`
- **THEN** the span's `agenta.model.selected` is `fable` and `agenta.model.substituted` is true

#### Scenario: A suffix match on another provider
- **WHEN** a Pi run asks for `together_ai/x` and `applyModel` selects `openrouter/x`
- **THEN** `agenta.model.substituted` is true

### Requirement: A key without credit is not a broken model

When a run fails with an error that `qa_matrix_lib.out_of_credit()` matches, the command SHALL report the case as `no_credit` with the text "key has no credit", and SHALL NOT count it as a failure.

#### Scenario: An exhausted Gemini key
- **WHEN** the provider answers "insufficient_quota" for a Gemini case
- **THEN** the case status is `no_credit`, the table shows "key has no credit", and the exit code ignores the case

#### Scenario: A rate limit is a failure
- **WHEN** the provider answers "rate_limit_error: please slow down"
- **THEN** the case status is `fail`

### Requirement: Results as a table and a JSON file

The command SHALL print a table with one row per case, write the same table to `<out>/results.md`, write `<out>/results.json` in the documented shape, and exit with code 1 when any case is `fail`.

#### Scenario: One failure among three cases
- **WHEN** two cases pass and one fails
- **THEN** both files list all three cases, and the exit code is 1

### Requirement: Subscription logins are checked through the sidecar

On route `subscription`, the command SHALL use the operator-mounted login of the subscription sidecar: Pi with provider `openai-codex`, Codex with the ChatGPT login, and Claude with the Claude login.

#### Scenario: No login is mounted
- **WHEN** the runner reports that a local subscription run needs a mounted subscription
- **THEN** the case is `not_run` with that reason
