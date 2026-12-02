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
- Judgment is used only for model labels, descriptions and 1 to 5 ratings (by the rating table
  in step 4), and for the tier of a model family that `audit_provider_models.py` reports as
  unplaced. Each is a draft in the pull request's drafts table.
- The session never edits a model list by hand. `audit_provider_models.py --apply` writes them.
- Every price change, shown or billed, is listed for the owner's approval. A billed price change
  is its own pull request.
- A harness update that a model in the catalog needs is done and tested in the catalog pull
  request, by [harness-update.md](harness-update.md). Saved agents must keep running after it.
- Nothing changed means no pull request and no push.
- When a case in the stop rules (end of this file) happens, follow that rule. Never guess a value.
- Public repository: no host, address, key, account id or customer name in a commit, pull
  request or comment. They live in the local env file.
- Dates: use the `date` that step 1 prints (UTC) for every branch name, title, report and
  `--date` argument. Never run `date` yourself.

### Decisions the session may not make

Each goes to the owner as an owner item, and the session changes nothing for it:

- Removing or changing a held price (`HELD_PRICES` in `generate_pi_catalog.py`), or adding one.
- Any other price decision: which source is right, a price below its cache price, a billed rate.
- Which model is first in a recommended list (the default of a new agent), other than by the
  balanced-first rule of step 4.
- A harness update that an open pull request already makes.
- Filling the place of a recommended model that failed the real-run check.
- Removing a model from `AGENTA_MODELS`, from `supported_llm_models`, or from any list because
  the provider stopped serving it.

### Time budget

About 45 minutes in all. Steps 1 to 3: 3 minutes. Step 4: 8 minutes. Step 5: 1 minute.
Step 6: 2 minutes without an update, 20 minutes with one. Step 7: 10 minutes. Steps 8 and 9:
5 minutes. A step that takes three times its budget: stop it, write what happened in `errors`,
and go to step 9.

## Local files

Nothing in this section is in the repository.

| Path | What it holds |
| --- | --- |
| `~/.agenta-model-check.env` (mode 600) | The variables below. Load it with `set -a; . ~/.agenta-model-check.env; set +a`. Never print it. |
| `$AGENTA_MODEL_SYNC_HOME` (default `~/agenta-model-sync/`) | `state.json`, `runs/<date>/`, `cache/`, `stack-before` |
| `$AGENTA_MODEL_SYNC_WORKTREE` (default `$AGENTA_MODEL_SYNC_HOME/worktree`) | The git worktree of the catalog branch. The job owns it. |
| `$AGENTA_MODEL_SYNC_WORKTREE-rate-card` | The git worktree of the rate card branch. The job owns it. |

Variables of the env file. None of them may be a name that a docker-compose file reads:
`daily_state.py start` refuses such an env file, because an exported variable reaches the test
stack's containers through `run.sh`.

| Variable | Used by |
| --- | --- |
| `AGENTA_MODEL_SYNC_HOME`, `AGENTA_MODEL_SYNC_WORKTREE` | optional; the defaults above |
| `AGENTA_MODEL_CHECK_ANTHROPIC_API_KEY` | `audit_provider_models.py` (Anthropic's model list) |
| `AGENTA_MODEL_CHECK_BASE`, `AGENTA_MODEL_CHECK_PROJECT_ID`, `AGENTA_MODEL_CHECK_API_KEY` | `check_model_runs.py` (step 7 passes them as `AGENTA_BASE`, `AGENTA_PROJECT_ID`, `AGENTA_API_KEY` to that one command) |
| `AGENTA_MODEL_CHECK_STACK_DIR` | the worktree of this clone that the test stack runs from |
| `AGENTA_MODEL_CHECK_RUNSH_ARGS` | the `run.sh` flags of the test stack (license, mode, env file) |
| `AGENTA_MODEL_CHECK_RUNNER_IMAGE` | the image tag of the test stack's runner, for example `<project>-runner:latest` |

The env file wins over a value exported before it is loaded. A trial run that must not touch
the real state exports both `AGENTA_MODEL_SYNC_HOME` and `AGENTA_MODEL_SYNC_WORKTREE` after the
env line, in every command.

The test stack is a shared dev stack with the LLM gateway on, the vault keys of the providers it
tests, and the subscription logins it has. Other sessions use it, and containers outside its
compose project can use its images. Step 7 puts it back as it was.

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
    { "kind": "no_credit", "subject": "openai key of the test stack has no credit", "first_seen": "2026-12-02", "reported_on": "2026-12-02" }
  ]
}
```

`last_run.outcome` is `no_change`, `pr_opened`, `pr_updated`, `dry_run` or `error`. Held prices
are in the code (`HELD_PRICES`), not in the state. An owner item stays until a run no longer
reports it, and keeps its first date. A run that ends with `error` keeps the items it did not
check.

Owner items. Write the `subject` exactly by this table, so that the same item matches from day
to day. Put values that change from day to day in `detail`.

| `kind` | `subject` | `detail` |
| --- | --- | --- |
| `no_credit` | `<provider> key of the test stack has no credit` | |
| `held_price` | `<model id>: price held` | held, upstream (Pi) and OpenRouter or vendor values per field |
| `price_check` | `<model id>: <field> price is below its cache-read price` | the values |
| `model_removed` | `<model id> left the provider list and is in <list>` | |
| `harness_update_pending` | `<package> <version>: pull request <number> makes this update` | the models it brings |
| `harness_update_failed` | `<package> <version>: <check> failed` | last error line |
| `model_run_failed` | `<model id> failed on <harness> <route>` | the failed checks |
| `unplaced_family` | `<model id> has no tier` | |
| `merge_conflict` | `<branch> conflicts with <release_branch>` | |
| `stack_not_clean` | `the test stack worktree has uncommitted changes` | |
| `stack_merge_conflict` | `<branch> conflicts with the test stack branch` | |
| `stack_not_restored` | `the test stack still runs <branch>` | |
| `stack_refused` | `<branch> has a migration or a hosting change` | the files |
| `probe_failed` | `<harness>: the model probe failed` | |

## Steps

`$SKILL` is `.agents/skills/sync-model-catalog`. `$RUN` is the `run_dir` that step 1 prints.
Step 1 runs from the repository checkout the session starts in. Every later command runs from
the root of `$AGENTA_MODEL_SYNC_WORKTREE`. A shell does not keep variables from one command to
the next: start each command with the env line of step 1, and write `$RUN`, `$START`,
`$RATE_CARD_START` and `$STACK_BEFORE` as the literal values you got. Add `--dry-run` to
`start` and `finish` for a trial: it pushes nothing and opens no pull request.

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

`git worktree add` runs a repository hook that installs the web dependencies (about a minute,
needs the network). A failed hook does not stop the job: the job does not use them. The reset
drops what an earlier run left behind. Then:

- The state has an open catalog pull request: check out its branch and merge the release branch
  locally: `git checkout -B <branch> origin/<branch> && git merge --no-ff --no-edit origin/<release_branch>`.
  When the pull request's base is an older release branch, change the base:
  `gh api -X PATCH repos/Agenta-AI/agenta/pulls/<number> -f base=<release_branch>`.
- Otherwise: `git checkout -B chore/model-catalog-<date> origin/<release_branch>`.
- A merge conflict: `git merge --abort`, stop with outcome `error`, owner item `merge_conflict`.
- `$SKILL/daily.md` is missing in the worktree: the release branch does not carry the job yet.
  Stop with outcome `error`.

Record the start: `START=$(git rev-parse HEAD)`. Step 8 compares with it.

### 3. Regenerate the catalog from the newest Pi list

```bash
uv run $SKILL/generate_pi_catalog.py --changes-out $RUN/catalog-changes.json
cp $RUN/catalog-changes.json $RUN/catalog-changes-step3.json
```

Output: both generated files (written only when their models changed) and the change summary.
The copy keeps today's change rows; step 6 can rewrite `catalog-changes.json`.

| Field of the summary | Rule |
| --- | --- |
| `added`, `changed`, `relisted` | Rows of the changes table. Real-run cases by step 7. |
| `removed`, `retired` | Rows of the changes table. A retired model in `AGENTA_MODELS` (`api/oss/src/core/gateways/llms/catalog.py`) or in `supported_llm_models`: owner item `model_removed`. |
| `price_changes` | Rows of the price table. A new price whose input or output is below its cache-read price: owner item `price_check`, and pass that model to `--exclude` in step 4. |
| `held_prices` | Owner item `held_price` for each entry: `detail` gives the held, upstream and OpenRouter (or vendor page) values. Never change `HELD_PRICES`. |
| `overlay_ids_not_in_catalog` | Remove those keys from `pi_models.curated.json` (text edit, one block each); list them. |
| `installed_pi_price_differences` | Report only (`finish` counts them). Never change the runner to override Pi's price. |

### 4. Recommended models and provider lists

```bash
uv run $SKILL/audit_provider_models.py --out $RUN/proposal.json
```

Output: per provider (`openrouter`, `anthropic`, `openai`, `gemini`) `current`, `proposed`,
`tiers`, `not_in_catalog`, `skipped_preview`, `unplaced`; and `supported_llm_models` changes.

The first model of a list is the default of a new agent, and it is a balanced model (owner
decision). The tiers, in list order:

| Provider | Order of the list (first is the default) |
| --- | --- |
| `anthropic` | Sonnet (balanced), Fable, Opus, Haiku: the newest active model of each line |
| `gemini` | newest Flash that is not Lite (balanced), largest (Pro, Argon, Carbon), Neon, Hydrogen, Flash Lite |
| `openai` | middle tier, today Terra (balanced), Astra (largest), Sol (large), Luna or mini (small) |
| `openrouter` | usage ranking; a `:free` id is never in the list |

- `status: not_checked`: that provider stays as it is; name the reason in the report.
- `unplaced`: place the family with a pattern in `TIERS` or `IGNORED` of the script (judgment, a
  draft), rerun the `--out` command. When the tier is not clear from the vendor's model page:
  owner item `unplaced_family`.
- `not_in_catalog`, `skipped_preview`: report only.

Drafts. For each model that enters a recommended list and has no overlay entry with a
description and ratings, write `$RUN/drafts.json` (`{"<model id>": {"label", "description",
"ratings": {"cost", "intelligence", "speed"}}}`). Read the description from the source in this
table, never from memory, and name the URL in the drafts table:

| Provider | Source |
| --- | --- |
| `openai` | `https://developers.openai.com/api/docs/models/<model>` |
| `anthropic` | `https://platform.claude.com/docs/en/about-claude/models/overview` |
| `gemini` | `https://ai.google.dev/gemini-api/docs/models.md.txt` |
| `openrouter` | the `description` of the model in `https://openrouter.ai/api/v1/models` |
| other | the vendor's model page |

Ratings, 1 to 5, higher is better:

| Rating | 5 | 4 | 3 | 2 | 1 |
| --- | --- | --- | --- | --- | --- |
| `cost` (input $ per million tokens) | below 0.5 | 0.5 to below 1.5 | 1.5 to below 3 | 3 to below 6 | 6 or more |
| `intelligence` (tier) | largest | large or balanced | everyday | small | an older family |
| `speed` (tier) | small | balanced or everyday | large | largest | a reasoning-only model |

Then write the lists and the drafts. A model that failed the real-run check (step 7) or a
`price_check` model goes in `--exclude`; no other model takes its place:

```bash
uv run $SKILL/audit_provider_models.py --apply $RUN/proposal.json --overlay $RUN/drafts.json --date <date> [--exclude <model id> ...]
```

It rewrites each changed list in `PROVIDER_DEFAULT_MODELS` (`capabilities.py`) and
`supported_llm_models["openrouter"]` (`assets.py`) with its comment, appends the
`supported_llm_models` additions, and adds the drafts to `pi_models.curated.json` as text.
Leave out `--overlay` when there are no drafts.

Then run the tests a list change can break:

```bash
(cd sdks/python && uv sync --locked && uv run --no-sync python -m pytest \
  oss/tests/pytest/unit/test_supported_llm_models.py oss/tests/pytest/unit/agents -q)
(cd api && uv sync --locked && uv run --no-sync python -m pytest \
  oss/tests/pytest/unit/gateways oss/tests/pytest/unit/secrets oss/tests/pytest/unit/tracing \
  oss/tests/pytest/unit/providers -q)
```

A failure on an added `supported_llm_models` id means LiteLLM lacks it: remove that id from the
list (text edit) and list it as "not added to the prompt apps". The tests check rules, not ids:
never edit a test to make a list change pass. Any other failure: stop with outcome `error`.

### 5. Billed prices

```bash
(cd api && uv run --no-sync python ../$SKILL/check_rate_card.py --out $RUN/rate-card.json)
```

Output: `findings`, each `below_cost`, `below_cost_soon` or `vendor_changed`, with the model, the
first date and the fields.

- No findings: nothing to do.
- Findings, and the state names an open rate card pull request that already has a row for that
  model and date: nothing to do.
- Otherwise, in the rate card worktree `$AGENTA_MODEL_SYNC_WORKTREE-rate-card` (create, reset and
  clean it as in step 2): continue the open rate card pull request's branch (merge the release
  branch in, as in step 2), or make `fix/rate-card-<date>` from `origin/<release_branch>`. Record
  `RATE_CARD_START=$(git rev-parse HEAD)`. In `api/ee/src/core/measurements/rate_card.py`, add a
  `DatedVendorRates` row with the vendor price and the finding's date as `effective_from`
  (`vendor_changed` and `below_cost_soon`), or today (`below_cost`). Add its test amounts to
  `api/ee/tests/pytest/unit/measurements/test_measurements_charges.py` and its row to the credit
  table of `docs/docs/administration/billing/01-plans-and-credits.mdx`. Run
  `(cd api && uv run --no-sync python -m pytest ee/tests/pytest/unit/measurements -q)`. The pull
  request lists each row for the owner's approval. Commit, and continue with step 8 for this
  branch.

### 6. Harness versions

```bash
uv run $SKILL/check_harness_versions.py --release-branch <release_branch> --out $RUN/harness.json
```

Output: `packages` (pinned, latest, `newer`), `updates_needed` (harness, versions, the models
only the newer build has, for Pi only models the catalog lists), `pending` (the same, with the
open pull request that already moves the package), `errors`.

- `updates_needed` is empty: no harness update, even when a newer version exists.
- `pending`: owner item `harness_update_pending` for each. No update.
- Each `updates_needed` entry: follow [harness-update.md](harness-update.md) in this branch, one
  commit per harness. A failed check there: its stop rule. After a Pi update, rerun
  `uv run $SKILL/generate_pi_catalog.py --changes-out $RUN/catalog-changes.json` so the installed
  Pi price differences match the new Pi; the change rows stay in `catalog-changes-step3.json`.
- `errors`: owner item `probe_failed` for each.

### 7. Real-run check

Skip this step when the case list below is empty.

Commit the catalog branch first. The stack's worktree is a worktree of the same clone, so it sees
the local branch. Before the deploy, check each condition; one that fails means every case is
`not_run` and the step ends:

- `df -BG --output=avail / | tail -1` shows at least 25 GB (else "not covered: disk").
- `git diff --name-only origin/<release_branch>...HEAD -- api/oss/databases/postgres/migrations api/ee/databases/postgres/migrations hosting`
  is empty (else owner item `stack_refused`). Workers, cron and web bind-mount the same worktree,
  so a merge reaches them too, and a reset cannot undo a migration.

Deploy, run the cases, then put the stack back. `env $(...compose-unset)` keeps the session's
variables out of the containers:

```bash
cd "$AGENTA_MODEL_CHECK_STACK_DIR"
test -z "$(git status --porcelain --untracked-files=no)"   # not clean: every case not_run, owner item stack_not_clean
STACK_BEFORE=$(git rev-parse HEAD)
docker tag "$AGENTA_MODEL_CHECK_RUNNER_IMAGE" model-sync-runner:before   # only when the branch changes services/runner
echo "$STACK_BEFORE" > "$AGENTA_MODEL_SYNC_HOME/stack-before"   # before the merge, so a crash right after it is restored
git merge --no-ff --no-edit <branch> || { git merge --abort; rm -f "$AGENTA_MODEL_SYNC_HOME/stack-before"; }   # conflict: every case not_run, owner item stack_merge_conflict
env $(uv run "$AGENTA_MODEL_SYNC_WORKTREE/$SKILL/daily_state.py" compose-unset) \
  bash ./hosting/docker-compose/run.sh $AGENTA_MODEL_CHECK_RUNSH_ARGS --recreate api --recreate services --recreate runner
curl -fsS --retry 12 --retry-delay 10 --retry-all-errors "$AGENTA_MODEL_CHECK_BASE/api/health"
```

A branch that changes `services/runner/package.json` needs `--rebuild runner` in place of
`--recreate runner` in the deploy.

Run the cases from `$AGENTA_MODEL_SYNC_WORKTREE`, in the background with a 30 minute limit (a
foreground command stops at 10 minutes):

```bash
AGENTA_BASE="$AGENTA_MODEL_CHECK_BASE" AGENTA_PROJECT_ID="$AGENTA_MODEL_CHECK_PROJECT_ID" \
AGENTA_API_KEY="$AGENTA_MODEL_CHECK_API_KEY" timeout 1800 \
uv run $SKILL/check_model_runs.py --parallel 2 --case <case> [--case <case> ...] --out $RUN/model-runs
```

Then always run the restore, also when a case, `run.sh` or the health check failed:

```bash
cd "$AGENTA_MODEL_CHECK_STACK_DIR"
if [ "$(git rev-parse HEAD)" = "$STACK_BEFORE" ]; then rm -f "$AGENTA_MODEL_SYNC_HOME/stack-before"
elif [ "$(git rev-parse HEAD^1)" = "$STACK_BEFORE" ] && [ -z "$(git status --porcelain --untracked-files=no)" ]; then
  git reset -q --hard "$STACK_BEFORE" && rm "$AGENTA_MODEL_SYNC_HOME/stack-before"
  docker image inspect model-sync-runner:before >/dev/null 2>&1 \
    && docker tag model-sync-runner:before "$AGENTA_MODEL_CHECK_RUNNER_IMAGE" && docker rmi model-sync-runner:before
  env $(uv run "$AGENTA_MODEL_SYNC_WORKTREE/$SKILL/daily_state.py" compose-unset) \
    bash ./hosting/docker-compose/run.sh $AGENTA_MODEL_CHECK_RUNSH_ARGS --recreate api --recreate services --recreate runner
fi
```

When neither test holds, another session changed the stack: do not reset; owner item
`stack_not_restored`. The restore never builds. Never push from the stack's worktree.

Cases (`harness,provider,model,route`). Build the list in this order, and stop at 20 cases. The
cases after the 20th are not run: list them in the pull request as `not_run` with reason "daily
limit", and put their count in the draft report's `cases_over_limit`.

1. For each provider whose first recommended model changed: `pi_core,<provider>,<first model>,gateway`.
2. Each model that enters a recommended list, in the order of the proposal (providers in the
   order `openrouter`, `anthropic`, `openai`, `gemini`): `pi_core,<provider>,<id>,gateway`.
3. Each harness update, for each new model: Pi `openai-codex`:
   `pi_core,openai-codex,openai-codex/<model>,subscription`; Codex:
   `codex,openai,<model>,gateway` then `codex,openai,<model>,subscription`; Claude:
   `claude,anthropic,<alias or id>,gateway` then `claude,anthropic,<alias or id>,subscription`.
4. Each model of steps 1 and 2 that is in `AGENTA_MODELS`:
   `pi_core,<provider>,<id>,direct` then `pi_core,agenta,google/<model>,builtin`.
5. Each recommended model whose facts changed (`changed` in step 3):
   `pi_core,<provider>,<id>,gateway`.

A case already in the list is not added again. A model in no recommended list gets no case. A
price-only change gets no case. Example: Gemini's list gains `gemini/gemini-4-carbon` (in
`AGENTA_MODELS`) and OpenRouter's gains two models; the first models stay. The list is
`pi_core,gemini,gemini/gemini-4-carbon,gateway`, `pi_core,openrouter,openrouter/a/b,gateway`,
`pi_core,openrouter,openrouter/c/d,gateway` (step 2, OpenRouter first by provider order, so
Gemini moves after them), then `pi_core,gemini,gemini/gemini-4-carbon,direct` and
`pi_core,agenta,google/gemini-4-carbon,builtin` (step 4).

| Status | Rule |
| --- | --- |
| `pass` | The row goes in the real-run table. |
| `fail` | Rerun step 4's `--apply` with `--exclude <model id>`: the model leaves `PROVIDER_DEFAULT_MODELS` only, and no model takes its place. Owner item `model_run_failed`. |
| `no_credit` | Owner item `no_credit` for that key. The model stays; the row says "key has no credit". |
| `not_run` | The row gives the reason (for example no subscription login). |

### 8. Pull request

Decide for each branch (catalog, rate card) on its own. A branch changed when
`git status --porcelain` is not empty or `git rev-parse HEAD` differs from its start (`START` for
the catalog branch, `RATE_CARD_START` for the rate card branch). A branch that did not change: on
an open pull request branch run `git reset -q --hard origin/<branch>` (drop the local merge of
step 2), and push nothing. When no branch changed, go to step 9.

For a changed branch, before pushing: `ruff format` and `ruff check --fix` on changed Python
folders. The test results of steps 4, 5 and 6 count when no file changed after them; rerun only
the tests of files changed later.

In a dry run, stop here: commit, push nothing, open nothing, and go to step 9.

Commit with conventional messages and no attribution lines. Push with
`git push -u origin <branch>`; check that `git ls-remote --heads origin <branch>` equals
`git rev-parse HEAD`. Never force-push. A failed push or `gh` command goes in `errors`.

| | Catalog | Rate card |
| --- | --- | --- |
| Branch | `chore/model-catalog-<date>` | `fix/rate-card-<date>` |
| Title | `chore(sdk): model catalog update, <date>` (with a harness update: `feat(runner): model catalog update and <harness> <version>, <date>`) | `fix(api): rate card rows for <models> from <effective date>` |

New pull request: `gh pr create --repo Agenta-AI/agenta --base <release_branch> --head <branch> --title "<title>" --body-file $RUN/pr-body.md` (ready, not draft). Open
pull request: push the new commits, rewrite the body with
`gh api -X PATCH repos/Agenta-AI/agenta/pulls/<number> -F body=@$RUN/pr-body.md`, and add one
comment that starts with `🤖 _The AI agent says:_ ` and lists today's rows. Check that the body file
is not empty before each use. A table longer than 15 rows goes in a file in the pull request's
comment thread or in `$RUN`, and the body gives its row count.

Catalog pull request body. Keep the rows of earlier days; the Day column tells them apart.

```markdown
Daily model catalog update. Sources: pi-ai <version> (integrity <hash>), models.dev read <date>,
OpenRouter ranking read <date>, npm harness versions read <date>.

## Needs your approval

(One line per decision: each owner item of this run, each price change, each first model.)

### First default (the model a new agent starts with): before -> after
| Provider | Before | After |

### Prices
| Day | Model | Field | Before | After | Source | Note |

### Recommended models
| Day | Provider | Before | After | Rule |

## Changes
| Day | Change | Model or file | Detail |

## Models a harness update drops
| Day | Model | Still served | What a saved agent gets |

## Drafts (written by the session, check the text)
| Day | Model | Field | Draft | Source URL |

## Real-run check
| Day | Harness | Model | Route | Status | Reason |

## Installed Pi prices that differ from the catalog (report only)
<count> rows; the list is in the run's catalog-changes.json.

## Open pull requests that touch the same files
| Pull request | Files | What this PR does about it |

## Version skew
(Only with a harness update. The standard text: "The runner and the agent service deploy
separately. A newer agent service with the older runner lists the new models; on the older runner,
a model the old harness build lacks fails on the routes named here: <routes>. An older agent
service with the newer runner lists fewer models; every listed model runs.")

## Release steps
(Only with a harness update: "Build snapshot `agenta-agent-sandbox-v<N>` in every Daytona
account before the runner image that asks for it deploys.")

## Tests
(Each command and its pass and fail counts.)

## Not covered
(Cases not run and why; models not added to the prompt apps and why; a skipped build.)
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
  "release_branch": "release/v0.132.1",
  "pull_requests": [
    { "kind": "catalog", "action": "opened", "number": 0, "url": "...", "branch": "chore/model-catalog-2026-12-02", "base": "release/v0.132.1" }
  ],
  "first_defaults": { "gemini": { "before": "gemini/gemini-3.7-flash", "after": "gemini/gemini-3.7-flash" } },
  "changes": { "models_added": 0, "models_removed": 0, "prices_changed": 0, "recommended_changed": 0, "harness_updates": [] },
  "owner_items": [ { "kind": "held_price", "subject": "<model id>: price held", "detail": "<values>" } ],
  "details": [ { "title": "Price changes", "path": "<file>", "count": 0 } ],
  "cases_over_limit": 0,
  "errors": []
}
```

`action` is `opened`, `updated` or `unchanged`; `number` is required. `recommended_changed`
counts providers. `first_defaults` has one entry per provider in the proposal. `details` names
each long table (more than 15 rows) and the file that holds it. `errors` holds each failed
command and its last error line. Then:

```bash
uv run $SKILL/daily_state.py finish --report $RUN/report-draft.json [--dry-run]
```

`finish` derives the outcome (`error` when `errors` is not empty or a job worktree has work that
is not pushed, then `dry_run`, `pr_opened`, `pr_updated`, else `no_change`), reads the real-run
counts, the installed Pi price differences and the npm versions from the step outputs in
`$RUN`, writes `runs/<date>/report.json` and `report.md`, updates `state.json` (not in a dry
run), and prints `report.md`. The session's last message is that `report.md`, unchanged.

## Stop rules

Stop the part, not the run, unless the rule says `error`.

| Case | What the session does |
| --- | --- |
| A new price below its cache-read price | Owner item `price_check`; the model goes in `--exclude`. No price edit. |
| A held price | Owner item `held_price`. No price edit. |
| The provider no longer serves a model in `AGENTA_MODELS`, `supported_llm_models` or a recommended list | Change nothing for that model; owner item `model_removed`. |
| An open pull request already makes a harness update | No update; owner item `harness_update_pending`. |
| A harness update fails a check of its checklist | Revert that harness's commit; keep the rest; owner item `harness_update_failed` with the failed check. |
| A real-run case fails | The model goes in `--exclude`; owner item `model_run_failed`. |
| A family that the tier table does not place, and its tier is not clear from the vendor's page | Leave it unplaced; owner item `unplaced_family`. |
| `$SKILL/daily.md` is missing in the job worktree | Outcome `error`. |
| A merge conflict on the catalog branch | `git merge --abort`; outcome `error`; owner item `merge_conflict`. |
| A test that a list change breaks, other than a LiteLLM id | Outcome `error`. |
| A script fails | Outcome `error` with the command and its last error line in `errors`. |
