# Daily job

A scheduled session runs this job about once a day. The task sends one line:

```text
Run the daily job of the sync-model-catalog skill.
```

The job keeps the model lists, the recommended models and the prices current. It opens at most
one catalog pull request and one rate card pull request against the open release branch. The
owner approves and the release merge queue merges. The session never merges.

## Rules

- Fixed steps run the scripts below. Two runs on the same inputs give the same file changes.
- Judgment is used only for model descriptions, 1 to 5 ratings, and the tier of a model family
  that `audit_provider_models.py` reports as unplaced. Each is a draft in the pull request's
  drafts table.
- Recommended models change only by the rules in `audit_provider_models.py`.
- Every price change, shown or billed, is listed for the owner's approval. A billed price change
  is its own pull request.
- A harness update that a new model needs is done and tested in the catalog pull request, by
  [harness-update.md](harness-update.md). Saved agents must keep running after it, and the pull
  request states the version skew.
- Nothing changed means no pull request and no push.
- When a case in the stop rules (end of this file) happens, follow that rule. Never guess a value.
- Public repository: no host, address, key, account id or customer name in a commit, pull
  request or comment. They live in the local env file.

## Local files

Nothing in this section is in the repository.

| Path | What it holds |
| --- | --- |
| `~/.agenta-model-check.env` (mode 600) | The variables below. Load it with `set -a; . ~/.agenta-model-check.env; set +a`. Never print it. |
| `$AGENTA_MODEL_SYNC_HOME` (default `~/agenta-model-sync/`) | `state.json`, `runs/<date>/`, `cache/` |
| `$AGENTA_MODEL_SYNC_WORKTREE` (default `$AGENTA_MODEL_SYNC_HOME/worktree`) | The git worktree of the catalog branch. The job owns it. |
| `$AGENTA_MODEL_SYNC_WORKTREE-rate-card` | The git worktree of the rate card branch. The job owns it. |

Variables of the env file:

| Variable | Used by |
| --- | --- |
| `AGENTA_MODEL_SYNC_HOME`, `AGENTA_MODEL_SYNC_WORKTREE` | optional; the defaults above |
| `ANTHROPIC_API_KEY` | `audit_provider_models.py` (Anthropic's model list) |
| `AGENTA_BASE`, `AGENTA_PROJECT_ID`, `AGENTA_API_KEY` | `check_model_runs.py`: the test stack and an API key of a project on it |
| `AGENTA_MODEL_CHECK_STACK_DIR` | the worktree of this clone that the test stack runs from (its source is bind-mounted) |
| `AGENTA_MODEL_CHECK_RUNSH_ARGS` | the `run.sh` flags of the test stack (license, mode, env file) |

The test stack is a shared dev stack with the LLM gateway on, the vault keys of the providers it
tests, and the subscription logins it has. Other sessions use it. Step 7 puts it back as it was.

## State file

`$AGENTA_MODEL_SYNC_HOME/state.json`, written by `daily_state.py`:

```json
{
  "schema_version": 1,
  "last_run": { "date": "2026-12-02", "outcome": "pr_opened", "report": "runs/2026-12-02/report.md" },
  "pull_requests": {
    "catalog": { "number": 0, "url": "...", "branch": "chore/model-catalog-2026-12-02", "base": "release/v0.132.1" },
    "rate_card": null
  },
  "versions_seen": { "pi_coding_agent": "1.7.0", "pi_acp": "0.0.35", "claude_agent_acp": "0.113.0", "codex_acp": "2.12.1", "openai_codex": "0.172.0" },
  "owner_items": [
    { "kind": "no_credit", "subject": "OpenAI key of the test stack has no credit", "first_seen": "2026-12-02", "reported_on": "2026-12-02" }
  ]
}
```

`last_run.outcome` is `no_change`, `pr_opened`, `pr_updated` or `error`. Held prices are in the
code (`HELD_PRICES` in `generate_pi_catalog.py`), not in the state. An owner item stays until a
run no longer reports it, and keeps its first date. A run that ends with `error` keeps the items
it did not check.

Owner items. Write the `subject` exactly by this table, so that the same item matches from day
to day:

| `kind` | `subject` |
| --- | --- |
| `no_credit` | `<provider> key of the test stack has no credit` |
| `price_check` | `<model id>: <field> price <value> is below its cache-read price` |
| `model_removed` | `<model id> left the provider list and is in <list>` |
| `harness_update_failed` | `<package> <version>: <check> failed` |
| `model_run_failed` | `<model id> failed on <harness> <route>` |
| `unplaced_family` | `<model id> has no tier` |
| `merge_conflict` | `<branch> conflicts with <release_branch>` |
| `stack_not_clean` | `the test stack worktree has uncommitted changes` |
| `stack_merge_conflict` | `<branch> conflicts with the test stack branch` |
| `stack_not_restored` | `the test stack still runs <branch>` |
| `probe_failed` | `<harness>: the model probe failed` (the error text goes in the report's `errors`) |

## Steps

`$SKILL` is `.agents/skills/sync-model-catalog`. `$RUN` is the `run_dir` that step 1 prints.
Step 1 runs from the repository checkout the session starts in. Every later command runs from
the root of `$AGENTA_MODEL_SYNC_WORKTREE`. A shell does not keep variables from one command to
the next: start each command with the env line of step 1, and write `$RUN`, `$START`,
`$RATE_CARD_START` and `$STACK_BEFORE` as the literal values you got.

### 1. Start

```bash
SKILL=.agents/skills/sync-model-catalog; set -a; . ~/.agenta-model-check.env; set +a; : "${AGENTA_MODEL_SYNC_HOME:=$HOME/agenta-model-sync}" "${AGENTA_MODEL_SYNC_WORKTREE:=$AGENTA_MODEL_SYNC_HOME/worktree}"
git fetch -q origin
uv run $SKILL/daily_state.py start
```

Output: JSON with `date`, `run_dir`, `release_branch` (the newest `release/v*` on origin),
`closed_pull_requests` (pull requests of the state that merged or closed since the last run; the
command cleared them) and `state`. It removes the step outputs an earlier run of the same day
left in `run_dir`. No release branch: stop with outcome `error`.

When `$AGENTA_MODEL_SYNC_HOME/stack-before` exists, an earlier run did not put the test stack
back. Run the restore block of step 7 with `STACK_BEFORE` set to the file's content.

### 2. Worktree and branch

```bash
[ -d "$AGENTA_MODEL_SYNC_WORKTREE" ] || git worktree add --detach "$AGENTA_MODEL_SYNC_WORKTREE" origin/<release_branch>
cd "$AGENTA_MODEL_SYNC_WORKTREE" && git reset -q --hard && git clean -fdq
```

The reset drops what an earlier run left behind. Then:

- The state has an open catalog pull request: check out its branch and merge the release branch
  locally: `git checkout -B <branch> origin/<branch> && git merge --no-ff --no-edit origin/<release_branch>`.
  When the pull request's base is an older release branch, change the base:
  `gh api -X PATCH repos/Agenta-AI/agenta/pulls/<number> -f base=<release_branch>`.
- Otherwise: `git checkout -B chore/model-catalog-<date> origin/<release_branch>`.
- A merge conflict: `git merge --abort`, stop with outcome `error`, owner item `merge_conflict`.

Record the start: `START=$(git rev-parse HEAD)`. Step 8 compares with it.

### 3. Regenerate the catalog from the newest Pi list

```bash
uv run $SKILL/generate_pi_catalog.py --changes-out $RUN/catalog-changes.json
```

Output: both generated files (written only when their models changed) and the change summary.

| Field of the summary | Rule |
| --- | --- |
| `added`, `changed`, `relisted` | Rows of the changes table. Real-run cases by the table in step 7. |
| `removed`, `retired` | Rows of the changes table. A retired model in `AGENTA_MODELS` (`api/oss/src/core/gateways/llms/catalog.py`) or in `supported_llm_models`: stop rule. |
| `price_changes` | Rows of the price table. A new price whose input is below its cache-read price: stop rule. |
| `held_prices` | Compare `upstream` with `held`. When the upstream price is right again, remove the entry from `HELD_PRICES`, rerun the generator, and list the change in the price table. |
| `overlay_ids_not_in_catalog` | Remove those keys from `pi_models.curated.json`; list them. |
| `installed_pi_price_differences` | Report only. Never change the runner to override Pi's price. |

### 4. Recommended models and provider lists

```bash
uv run $SKILL/audit_provider_models.py --out $RUN/proposal.json
```

Output: per provider (`openrouter`, `anthropic`, `openai`, `gemini`) the `current` and `proposed`
recommended list, `not_in_catalog`, `skipped_preview`, `unplaced`; and `supported_llm_models`
changes.

- `proposed` differs from `current`: set `PROVIDER_DEFAULT_MODELS[<provider>]` in
  `sdks/python/agenta/sdk/agents/capabilities.py` to `proposed`, and fix comments above it that
  the change makes wrong. Other providers stay as they are.
- `supported_llm_models` (`sdks/python/agenta/sdk/utils/assets.py`): replace the `openrouter` list
  with `proposed`; add each `add` id. Never remove an id of another provider: the prompt apps
  use them.
- `status: not_checked`: leave that provider unchanged and name the reason in the report.
- `unplaced`: place the family with a pattern in `TIERS` or `IGNORED` of the script (judgment,
  a draft), rerun, apply.
- `not_in_catalog`, `skipped_preview`: report only.
- Write a draft description and ratings in the curated overlay (`pi_models.curated.json`) for
  each model that enters a recommended list without one (job 3 of `SKILL.md`: vendor pages, never
  memory).

Then run the prompt check. A failure on an added `supported_llm_models` id means LiteLLM lacks
it: remove that addition and list it as "not added to the prompt apps".

```bash
(cd sdks/python && uv sync --locked && uv run --no-sync python -m pytest \
  oss/tests/pytest/unit/test_supported_llm_models.py oss/tests/pytest/unit/agents -q)
```

### 5. Billed prices

```bash
(cd api && uv sync --locked && uv run --no-sync python ../$SKILL/check_rate_card.py --out $RUN/rate-card.json)
```

Output: `findings`, each `below_cost`, `below_cost_soon` or `vendor_changed`, with the model, the
first date and the fields.

- No findings: nothing to do.
- Findings, and the state names an open rate card pull request that already has a row for that
  model and date: nothing to do.
- Otherwise, in the rate card worktree `$AGENTA_MODEL_SYNC_WORKTREE-rate-card` (create, reset and
  clean it as in step 2): continue the open rate card pull request's branch (merge the release
  branch in, as in step 2), or make `fix/rate-card-<date>` from `origin/<release_branch>`. Record
  `RATE_CARD_START=$(git rev-parse HEAD)`. In
  `api/ee/src/core/measurements/rate_card.py`, add a `DatedVendorRates` row with the vendor price
  and the finding's date as `effective_from` (`vendor_changed` and `below_cost_soon`), or today
  (`below_cost`). Add its test amounts to
  `api/ee/tests/pytest/unit/measurements/test_measurements_charges.py` and its row to the credit
  table of `docs/docs/administration/billing/01-plans-and-credits.mdx`. Run
  `(cd api && uv run --no-sync python -m pytest ee/tests/pytest/unit/measurements -q)`. The pull
  request lists each row for the owner's approval. Commit, and continue with step 8 for this
  branch.

### 6. Harness versions

```bash
uv run $SKILL/check_harness_versions.py --out $RUN/harness.json
```

Output: `packages` (pinned, latest, `newer`), `updates_needed` (harness, versions, the models
only the newer build has), `errors`.

- `updates_needed` is empty: no harness update, even when a newer version exists.
- Each entry: follow [harness-update.md](harness-update.md) in this branch, one commit per
  harness. A failed check there: stop rule.
- `errors`: owner item `probe_failed` for each.

### 7. Real-run check

Skip this step when the cases table below gives no case.

Commit the catalog branch first. The stack's worktree is a worktree of the same clone, so it sees
the local branch. Deploy, run the cases, then put the stack back:

```bash
cd "$AGENTA_MODEL_CHECK_STACK_DIR"
test -z "$(git status --porcelain --untracked-files=no)"   # not clean: every case not_run, owner item stack_not_clean
STACK_BEFORE=$(git rev-parse HEAD)
echo "$STACK_BEFORE" > "$AGENTA_MODEL_SYNC_HOME/stack-before"   # before the merge, so a crash right after it is restored
git merge --no-ff --no-edit <branch> || { git merge --abort; rm -f "$AGENTA_MODEL_SYNC_HOME/stack-before"; }   # conflict: every case not_run, owner item stack_merge_conflict
bash ./hosting/docker-compose/run.sh $AGENTA_MODEL_CHECK_RUNSH_ARGS --recreate api --recreate services --recreate runner
curl -fsS "$AGENTA_BASE/api/health"
# ... run the cases (below) from $AGENTA_MODEL_SYNC_WORKTREE ...
# restore: already back -> forget the file; HEAD is still the job's merge and no tracked file
# changed -> reset and redeploy
if [ "$(git rev-parse HEAD)" = "$STACK_BEFORE" ]; then rm -f "$AGENTA_MODEL_SYNC_HOME/stack-before"
elif [ "$(git rev-parse HEAD^1)" = "$STACK_BEFORE" ] && [ -z "$(git status --porcelain --untracked-files=no)" ]; then
  git reset -q --hard "$STACK_BEFORE" && rm "$AGENTA_MODEL_SYNC_HOME/stack-before" \
    && bash ./hosting/docker-compose/run.sh $AGENTA_MODEL_CHECK_RUNSH_ARGS --recreate api --recreate services --recreate runner
fi
```

Always run the restore (the last block), also when a case, `run.sh` or the health check
failed. When neither test holds, another session changed the stack: do not reset; owner item
`stack_not_restored`. A harness update or a new dependency needs
`--rebuild runner` (or `--rebuild api`) in place of `--recreate`, both times. Never push from the
stack's worktree.

Cases, one per model, harness and route the stack supports:

| What changed | Cases (`harness,provider,model,route`) |
| --- | --- |
| A model that enters a recommended list, or a recommended model whose facts changed | `pi_core,<provider>,<id>,gateway` |
| The same, for a model in `AGENTA_MODELS` | also `pi_core,<provider>,<id>,direct` and `pi_core,agenta,google/<model>,builtin` |
| A new `openai-codex` model | `pi_core,openai-codex,openai-codex/<model>,subscription` |
| A new Codex model | `codex,openai,<model>,gateway` and `codex,openai,<model>,subscription` |
| A new Claude model, or a tier alias whose `resolved_id` changed | `claude,anthropic,<alias or id>,gateway` and `claude,anthropic,<alias or id>,subscription` |
| A harness update | the cases above for its new models, plus each route of that harness with its first recommended model |

A model in no recommended list gets no case. A price-only change gets no case.

```bash
uv run $SKILL/check_model_runs.py --parallel 2 --case <case> [--case <case> ...] --out $RUN/model-runs
```

Output: `$RUN/model-runs/results.md` and `results.json`; exit code 1 when a case fails.

| Status | Rule |
| --- | --- |
| `pass` | The row goes in the real-run table. |
| `fail` | Take the model out of the recommended list in this branch. Owner item `model_run_failed`. |
| `no_credit` | Owner item `no_credit` for that key. The model stays; the row says "key has no credit". |
| `not_run` | The row gives the reason (for example no subscription login). |

Cases come from today's changes only. Cost limit: at most 20 cases per day (each case sends two
agent runs). Run them in this order: models that enter a recommended list, harness update cases,
other changed models. List the cases over the limit in the pull request's real-run table as
`not_run` with reason "daily limit", and count them in the draft report's `cases_over_limit`.

### 8. Pull request

Decide for each branch (catalog, rate card) on its own. A branch changed when
`git status --porcelain` is not empty or `git rev-parse HEAD` differs from its start
(`START` for the catalog branch, `RATE_CARD_START` for the rate card branch). A branch
that did not change: on an open pull request branch run `git reset -q --hard origin/<branch>`
(drop the local merge of step 2), and push nothing. When no branch changed, the outcome is
`no_change`; go to step 9.

For a changed branch, before pushing:

- `ruff format` and `ruff check --fix` on changed Python folders.
- `(cd sdks/python && uv run --no-sync python -m pytest oss/tests/pytest/unit/agents -q)`.
- When `services/runner` changed: `(cd services/runner && pnpm install --frozen-lockfile && pnpm build:extension && pnpm test && pnpm typecheck)`.

Commit with conventional messages and no attribution lines. Push with
`git push -u origin <branch>`; check that `git ls-remote --heads origin <branch>` equals
`git rev-parse HEAD`. Never force-push.

| | Catalog | Rate card |
| --- | --- | --- |
| Branch | `chore/model-catalog-<date>` | `fix/rate-card-<date>` |
| Title | `chore(sdk): model catalog update, <date>` (with a harness update: `feat(runner): model catalog update and <harness> <version>, <date>`) | `fix(api): rate card rows for <models> from <effective date>` |

New pull request: `gh pr create --repo Agenta-AI/agenta --base <release_branch> --head <branch> --title "<title>" --body-file $RUN/pr-body.md` (ready, not draft). Open
pull request: push the new commits, rewrite the body with
`gh api -X PATCH repos/Agenta-AI/agenta/pulls/<number> -F body=@$RUN/pr-body.md`, and add one
comment that starts with `🤖 _The AI agent says:_ ` and lists today's rows. Check that the body file
is not empty before each use.

Catalog pull request body. Keep the rows of earlier days; the Day column tells them apart.

```markdown
Daily model catalog update. Sources: pi-ai <version> (integrity <hash>), models.dev read <date>,
OpenRouter ranking read <date>, npm harness versions read <date>.

## Needs your approval

### Prices
| Day | Model | Field | Before | After | Source | Note |

### Recommended models
| Day | Provider | Before | After | Rule |

## Changes
| Day | Change | Model or file | Detail |

## Drafts (written by the session, check the text)
| Day | Model | Field | Draft |

## Real-run check
| Day | Harness | Model | Route | Status | Reason |

## Installed Pi prices that differ from the catalog (report only)
| Model | Installed Pi | Installed $/M input | Catalog $/M input |

## Version skew
(Only with a harness update: each mixed combination of API, agent service and runner.)

## Tests
(Each command and its pass and fail counts.)

## Not covered
(Cases not run and why; models not added to the prompt apps and why.)
```

The rate card pull request body lists each new row (model, field, vendor price, billed price,
effective date), the test command and its result.

Hand-off: the session never merges, never enables auto-merge and never pushes to a release
branch. Send each new or updated pull request to the session that runs the `release-conductor`
skill for this release, for its merge queue; the owner marks it there. When that session cannot
be reached, the report names the pull request for the owner.

### 9. Report

Run this step on every run, also after a stop with `error`. Write `$RUN/report-draft.json`:

```json
{
  "date": "2026-12-02",
  "pull_requests": [
    { "kind": "catalog", "action": "opened", "number": 0, "url": "...", "branch": "chore/model-catalog-2026-12-02", "base": "release/v0.132.1" }
  ],
  "changes": { "models_added": 0, "models_removed": 0, "prices_changed": 0, "recommended_changed": 0, "harness_updates": [] },
  "owner_items": [ { "kind": "no_credit", "subject": "OpenAI key of the test stack has no credit" } ],
  "cases_over_limit": 0,
  "errors": []
}
```

`action` is `opened`, `updated` or `unchanged`. `errors` holds each failed command and its last
error line. Then:

```bash
uv run $SKILL/daily_state.py finish --report $RUN/report-draft.json
```

`finish` derives the outcome (`error` when `errors` is not empty, then `pr_opened`, `pr_updated`,
else `no_change`), reads the real-run counts, the installed Pi price differences and the npm
versions from the step outputs in `$RUN`, writes `runs/<date>/report.json` and `report.md`,
updates `state.json`, and prints `report.md`. The session's last message is that `report.md`,
unchanged.

## Stop rules

Stop the part, not the run, unless the rule says `error`.

| Case | What the session does |
| --- | --- |
| A new price below its cache-read price | Keep the committed price with a `HELD_PRICES` entry (reason: waits for the owner's check), rerun the generator, owner item `price_check`. A new model with such a price enters no recommended list. |
| The provider no longer serves a model in `AGENTA_MODELS`, `supported_llm_models` or a recommended list | Change nothing for that model except the recommended list rule; owner item `model_removed`. |
| A harness update fails a check of its checklist | Revert that harness's commit; keep the rest; models that need it enter no recommended list; owner item `harness_update_failed` with the failed check. |
| A case is `no_credit` | Owner item `no_credit`; the model is not broken. |
| A merge conflict on the catalog branch | `git merge --abort`; outcome `error`; owner item `merge_conflict`. |
| A family that the tier table does not place, and its tier is not clear from the vendor's page | Leave it unplaced; owner item `unplaced_family`. |
| A script fails | Outcome `error` with the command and its last error line in `errors`. |
