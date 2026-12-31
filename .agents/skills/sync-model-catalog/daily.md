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
  The one exception is `retired_llm_models` (SKILL.md job 6).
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
- Working folder: a shell can go back to the session's start folder after each command. From
  step 2 on, every command starts with the env line of the Steps section, which ends with
  `cd "$AGENTA_MODEL_SYNC_WORKTREE"`. A bare `git` command without it can act on the wrong
  checkout.
- Git hooks: the job worktree shares the hooks of the clone. Run `git worktree add` and
  `git checkout` with `-c core.hooksPath=/dev/null` as step 2 shows (the hooks install web
  dependencies the job does not use, about 3 GB). `git commit` keeps the hooks: they run the
  secret scan. Ignore what a hook prints about other checkouts, and never move, edit or delete
  a hook file.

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
| `$AGENTA_MODEL_SYNC_WORKTREE` (default `$AGENTA_MODEL_SYNC_HOME/worktree`) | The git worktree of the catalog branch. The job owns it. The env file can set it to another folder: always write the variable, never the default path. |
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

Tools that must be on the box before the job runs:

- `uv`, `gh` (logged in), `git` and `docker`.
- `gitleaks`: the pre-commit hook runs it for the secret scan. Without it, `git commit` fails
  with "Executable `gitleaks` not found".
- Node.js 22.13 or newer as `node` on `PATH` for `git push`: the pre-push hook runs `pnpm`,
  which refuses an older Node.js. When the default `node` is older, put the Node.js 22 `bin`
  folder first on `PATH` in the commands of step 8.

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
    { "kind": "no_credit", "subject": "openai key of the test stack has no credit", "first_seen": "2026-12-02", "reported_on": "2026-12-02" },
    { "kind": "model_run_failed", "subject": "openrouter/a/b failed on pi_core gateway", "model": "openrouter/a/b", "detail": "tool_call", "first_seen": "2026-12-01", "reported_on": "2026-12-02" }
  ]
}
```

`last_run.outcome` is `no_change`, `pr_opened`, `pr_updated`, `dry_run` or `error`. Held prices
are in the code (`HELD_PRICES`), not in the state.

An open owner item stays until today's data resolves it, and keeps its first date. The draft
does not need to repeat an open item: `finish` keeps every item of the state that today's data
does not resolve. Write today's new items in the draft, and the open items whose `detail`
changed. After a run that ends with `error`, only the branch rule below can resolve an item.
`finish` (`is_resolved` in `daily_state.py`) resolves an item by these rules:

| `kind` | Resolved when |
| --- | --- |
| `held_price` | Today's `catalog-changes.json` does not list the model in `held_prices`. |
| `price_check` | Today's generated catalog has no such model, or its input and output prices are not below its cache-read price. |
| `model_removed` | Today's generated catalog lists the model again (not retired), or no model list file names it any more (in any spelling, also an OpenAI id without `openai/`). An id that is only in `retired_llm_models` (`assets.py`) counts as removed. |
| `unplaced_family` | Today's `proposal.json` checked every provider and does not list the model in `unplaced`. |
| `harness_update_pending` | Today's `harness.json` has no `errors` and no `pending` entry for that package and version. |
| `harness_update_failed` | Today's `harness.json` has no `errors` and no `updates_needed` or `pending` entry for that package and version. |
| `probe_failed` | Today's `harness.json` has no `errors` entry for that harness. |
| `model_run_failed` | A real-run case of the model passed today. |
| `no_credit` | A real-run case of that provider passed today. A route that still has no credit adds the item again in today's draft. |
| `stack_refused`, `stack_merge_conflict`, `stack_not_restored` | The branch in the subject is gone from origin, or every pull request of it is merged or closed. |
| `stack_refused`, `stack_merge_conflict`, `stack_not_clean` | Step 7 deployed today (`model-runs/results.json` exists). |
| `stack_not_restored` | `$AGENTA_MODEL_SYNC_HOME/stack-before` is gone: the stack is back. |
| `merge_conflict`, `run_check_skipped` | The run did not end with `error`. `finish` adds `run_check_skipped` again when it still applies. |
| any other kind | Never by `finish`: the owner removes it from the state. |

A step that did not run resolves nothing of its kinds: its output file is absent.

The models of open `model_run_failed` and `price_check` items stay out of the recommended
lists: `start` prints them as `exclude`, and step 4 passes each one to `--exclude`. Step 7 runs
each of them again, so a model comes back only after a real run passes it.

Owner items. Write the `subject` exactly by this table, so that the same item matches from day
to day. Put values that change from day to day in `detail`. `model_run_failed` and
`price_check` items also need `model`: the model id.

| `kind` | `subject` | `detail` |
| --- | --- | --- |
| `no_credit` | `<provider> key of the test stack has no credit` | |
| `held_price` | `<model id>: price held` | held, upstream (Pi) and OpenRouter or vendor values per field (step 3 gives the command) |
| `price_check` | `<model id>: <field> price is below its cache-read price` | the values |
| `model_removed` | `<model id> left the provider list and is in <list>` | |
| `harness_update_pending` | `<package> <version>: pull request <number> makes this update` | the models it brings, and the routes that fail on them until that pull request merges: the `cases` of the `pending` entry |
| `harness_update_failed` | `<package> <version>: <check> failed` | last error line |
| `model_run_failed` | `<model id> failed on <harness> <route>` | the failed checks |
| `unplaced_family` | `<model id> has no tier` | |
| `merge_conflict` | `<branch> conflicts with <release_branch>` | |
| `stack_not_clean` | `the test stack worktree has uncommitted changes` | |
| `stack_merge_conflict` | `<branch> conflicts with the test stack branch` | |
| `stack_not_restored` | `the test stack still runs <branch>` | |
| `stack_refused` | `<branch> has a migration or a hosting change` | the files |
| `probe_failed` | `<harness>: the model probe failed` | |
| `run_check_skipped` | `the real-run check did not run` | written by `finish`, not by the session: the case count and the reason |

A change of a first model (the default of a new agent) and a model that leaves a recommended
list are not owner items. `finish` lists them under "Needs your decision" from
`recommended-changes.json`.

## Steps

`$SKILL` is `.agents/skills/sync-model-catalog`. `$RUN` is the `run_dir` that step 1 prints.
Step 1 runs from the repository checkout the session starts in. Every later command runs from
the root of `$AGENTA_MODEL_SYNC_WORKTREE`. A shell does not keep variables or the folder from
one command to the next: start each command of step 2 and later with this env line, and write
`$RUN`, `$START`, `$RATE_CARD_START` and `$STACK_BEFORE` as the literal values you got:

```bash
SKILL=.agents/skills/sync-model-catalog; set -a; . ~/.agenta-model-check.env; set +a; : "${AGENTA_MODEL_SYNC_HOME:=$HOME/agenta-model-sync}" "${AGENTA_MODEL_SYNC_WORKTREE:=$AGENTA_MODEL_SYNC_HOME/worktree}"; cd "$AGENTA_MODEL_SYNC_WORKTREE"
```

Step 2 creates the worktree, so its first command runs without the `cd`. Add `--dry-run` to
`start` and `finish` for a trial: it pushes nothing and opens no pull request.

### 1. Start

```bash
SKILL=.agents/skills/sync-model-catalog; set -a; . ~/.agenta-model-check.env; set +a; : "${AGENTA_MODEL_SYNC_HOME:=$HOME/agenta-model-sync}" "${AGENTA_MODEL_SYNC_WORKTREE:=$AGENTA_MODEL_SYNC_HOME/worktree}"
git fetch -q origin
uv run $SKILL/daily_state.py start
```

Output: JSON with `date`, `run_dir`, `release_branch` (the newest `release/v*` on origin),
`closed_pull_requests` (pull requests of the state that merged or closed since the last run; the
command cleared them), `exclude` (the models that open owner items keep out of the recommended
lists) and `state`. It empties `run_dir`: an earlier run of the same day leaves nothing there.

`start` also checks that `origin/<release_branch>` carries every file the job runs (the
scripts and checklists of this folder, and the runner script that harness-update.md uses).
When there is no release branch or a file is missing, it prints `error` (and `missing_files`)
and exits with code 1. Stop with outcome `error`: go to step 9 with that `error` line in
`errors`. Do not take the files from another branch.

When `$AGENTA_MODEL_SYNC_HOME/stack-before` exists, an earlier run did not put the test stack
back. Run the restore block of step 7 with `STACK_BEFORE` set to the file's content.

### 2. Worktree and branch

```bash
[ -d "$AGENTA_MODEL_SYNC_WORKTREE" ] || git -c core.hooksPath=/dev/null worktree add --detach "$AGENTA_MODEL_SYNC_WORKTREE" origin/<release_branch>
cd "$AGENTA_MODEL_SYNC_WORKTREE" && git reset -q --hard && git clean -fdq
```

The worktree takes about 350 MB. With the hooks on, the post-checkout hook installs the web
dependencies (about 3 GB and a minute), which the job does not use; `-c core.hooksPath=/dev/null`
skips it. If an earlier run made the worktree with the hooks on, remove its `web/node_modules`
folder once. The reset drops what an earlier run left behind. Then:

- The state has an open catalog pull request: check out its branch and merge the release branch
  locally: `git -c core.hooksPath=/dev/null checkout -B <branch> origin/<branch> && git merge --no-ff --no-edit origin/<release_branch>`.
  When the pull request's base is an older release branch, change the base:
  `gh api -X PATCH repos/Agenta-AI/agenta/pulls/<number> -f base=<release_branch>`.
- Otherwise: `git -c core.hooksPath=/dev/null checkout -B chore/model-catalog-<date> origin/<release_branch> && git branch --unset-upstream`.
  The checkout sets the release branch as the upstream of the new branch, so a plain
  `git push` would push to the release branch. `git branch --unset-upstream` removes it; the
  `git push -u` of step 8 sets the right upstream.
- A merge conflict: `git merge --abort`, stop with outcome `error`, owner item `merge_conflict`.
- `$SKILL/daily.md` is missing in the worktree: the release branch does not carry the job yet.
  Stop with outcome `error`. (Step 1 already stops on this; the check stays for a release
  branch that changed between the two steps.)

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
| `held_prices` | Owner item `held_price` for each entry: `detail` gives the held, upstream and OpenRouter (or vendor page) values per million tokens. The entry gives `held` and `upstream`; for an OpenRouter model, the command below the table prints OpenRouter's values. Never change `HELD_PRICES`. |
| `overlay_ids_not_in_catalog` | Remove those keys from `pi_models.curated.json` (text edit, one block each); list them. |
| `installed_pi_price_differences` | Report only (`finish` counts them). Never change the runner to override Pi's price. |

OpenRouter's current price of held models, per million tokens (give the ids without the
`openrouter/` prefix):

```bash
curl -fsS https://openrouter.ai/api/v1/models | python3 -c 'import json, sys; ids = sys.argv[1:]; [print(m["id"], {k: round(float(v) * 1e6, 4) for k, v in m["pricing"].items() if k in ("prompt", "completion", "input_cache_read")}) for m in json.load(sys.stdin)["data"] if m["id"] in ids]' moonshotai/kimi-k3.1-pro
```

`prompt` is the input price, `completion` the output price, `input_cache_read` the cache-read
price.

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
| `gemini` | newest Flash that is not Lite (balanced; the newest by release date, also when it is of an older generation than the largest models), largest (Pro, Argon, Carbon), Neon, Helium (or Hydrogen), Flash Lite |
| `openai` | middle tier, today Terra (balanced), Astra (largest), Sol (large), Luna or mini (small) |
| `openrouter` | the 10 most used; a `:free` id is never in the list. The order is stable: today's first model stays first while it is among the 3 most used non-free models that the Pi catalog lists, else the most used of those is first; the others keep today's order when the 10 models are the same, else they follow usage order |

- `status: not_checked`: that provider stays as it is; name the reason in the report.
- `unplaced`: place the family with a pattern in `TIERS` or `IGNORED` of the script (judgment, a
  draft), rerun the `--out` command. When the tier is not clear from the vendor's model page:
  owner item `unplaced_family`.
- `not_in_catalog`, `skipped_preview`: report only.

Drafts. For each model that enters a recommended list and has no overlay entry with a
description and ratings, write `$RUN/drafts.json` (`{"<model id>": {"label", "tagline", "description",
"ratings": {"cost", "intelligence", "speed"}}}`). Read the description from the source in this
table, never from memory, and name the URL in the drafts table:

| Provider | Source |
| --- | --- |
| `openai` | `https://developers.openai.com/api/docs/models/<model>` |
| `anthropic` | `https://platform.claude.com/docs/en/about-claude/models/overview` |
| `gemini` | `https://aistudio.google.com/docs/models.md.txt` (the old `ai.google.dev` address redirects there; use `curl -L`) |
| `openrouter` | the `description` of the model in `https://openrouter.ai/api/v1/models` |
| other | the vendor's model page |

A description says what the model is for. It does not say how new or old the model is
("previous-generation", "latest", "newest", "new"): those words go stale, and a user reads
them in the model picker. Leave such words of the vendor's text out.

Ratings, 1 to 5, higher is better:

| Rating | 5 | 4 | 3 | 2 | 1 |
| --- | --- | --- | --- | --- | --- |
| `cost` (input $ per million tokens) | below 0.5 | 0.5 to below 1.5 | 1.5 to below 3 | 3 to below 6 | 6 or more |
| `intelligence` (tier) | largest | large or balanced | everyday | small | an older family |
| `speed` (tier) | small | balanced or everyday | large | largest | a reasoning-only model |

- The tier is the one `proposal.json` gives (`tiers`, or the line for Anthropic).
- A model without a tier (OpenRouter, and other providers): copy `intelligence` and `speed`
  from the same model on its vendor's provider when the overlay has them (for example
  `openrouter/google/gemini-4-neon` from `gemini/gemini-4-neon`). Else use intelligence 4 and
  speed 3. `cost` always follows the table.
- "An older family" is a model of an older generation than the newest of its provider, in a
  tier that has a newer model.
- "A reasoning-only model" is a model the vendor page says always reasons before it answers.
  `reasoning: true` in the catalog only means the model can reason; it does not make it 1.

Then write the lists and the drafts. These models go in `--exclude`, and no other model takes
their place: each model of `exclude` that step 1 printed, a model of a new `price_check` item
of today, and a model that fails the real-run check today (step 7):

```bash
uv run $SKILL/audit_provider_models.py --apply $RUN/proposal.json --overlay $RUN/drafts.json --date <date> --changes-out $RUN/recommended-changes.json [--exclude <model id> ...]
```

It rewrites each changed list in `PROVIDER_DEFAULT_MODELS` (`capabilities.py`) and
`supported_llm_models["openrouter"]` (`assets.py`) with its comment, appends the
`supported_llm_models` additions, and adds the drafts to `pi_models.curated.json` as text.
Leave out `--overlay` when there are no drafts. `recommended-changes.json` gives, per provider,
the list before and after, the ids that enter (`added`) and leave (`removed`) it, the ids held
out by `--exclude`, the first model before and after, and `first_reason`: one sentence on why
the first model changes. For OpenRouter, `proposal.json` gives `first_rank`, the usage rank of
today's first model (null when it is no longer among the most used). When that model falls
out of the top 3, the most used model becomes first. That is not a swap of two ranks: copy
`first_reason` into the "Why" column of the pull request, and do not write "swap". Steps 7, 8
and 9 read it.

The job applies removals; it does not hold them. A saved agent or connection can still use a
model that left a recommended list, so the pull request lists every removed id under "Needs
your approval", and the owner approves them with the rest. This is the review that SKILL.md
job 6 asks for.

Update `retired_llm_models` as SKILL.md job 6 says. Then run the tests a list change can break:

```bash
(cd sdks/python && uv sync --locked && uv run --no-sync python -m pytest \
  oss/tests/pytest/unit/test_supported_llm_models.py \
  oss/tests/pytest/unit/test_retired_llm_models.py oss/tests/pytest/unit/agents -q)
(cd api && uv sync --locked && uv run --no-sync python -m pytest \
  oss/tests/pytest/unit/gateways oss/tests/pytest/unit/secrets oss/tests/pytest/unit/tracing \
  oss/tests/pytest/unit/providers -q)
```

A failure on an added `supported_llm_models` id means LiteLLM lacks it: remove that id from the
list (text edit) and list it as "not added to the prompt apps". The tests check rules, not ids:
never edit a test to make a list change pass. For a failure that SKILL.md job 6 names, do what it
says. Any other failure: stop with outcome `error`.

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
only the newer build has, for Pi only models the catalog lists, and `cases`: the real-run cases
of those models, which are also the routes where they fail on the pinned build), `pending` (the
same, with the open pull request that already moves the package), `errors`.

- `updates_needed` is empty: no harness update, even when a newer version exists.
- `pending`: owner item `harness_update_pending` for each, with the models and the routes of
  its `cases` in `detail` (for example "brings gpt-6.2-astra, gpt-6.2-sol; until it merges they
  fail on the Pi ChatGPT subscription route: openai-codex/gpt-6.2-astra, ..."). No update.
- Each `updates_needed` entry: follow [harness-update.md](harness-update.md) in this branch, one
  commit per harness. A failed check there: its stop rule. After a Pi update, rerun
  `uv run $SKILL/generate_pi_catalog.py --changes-out $RUN/catalog-changes.json` so the installed
  Pi price differences match the new Pi; the change rows stay in `catalog-changes-step3.json`.
- `errors`: owner item `probe_failed` for each.

### 7. Real-run check

Print the case list (the rules are under "Cases" below; the command applies them):

```bash
uv run $SKILL/daily_state.py cases --run-dir $RUN [--skip-harness <harness> ...]
```

Pass `--skip-harness` for a harness whose update failed and was reverted in step 6. Output:
`count` (every case of the rules), `cases` (the first 20, to run) and `over_limit` (the rest).
Write `count` as `real_run.cases` in the draft report of step 9, also when the step does not
run. Skip the rest of this step when `count` is 0.

Commit the catalog branch first. The stack's worktree is a worktree of the same clone, so it sees
the local branch. Then print how the deploy treats the runner:

```bash
uv run $SKILL/daily_state.py deploy-mode --release-branch <release_branch>
```

Output: `runner` (`rebuild` when the branch changes a file under `services/runner/`, else
`recreate`), `runsh_runner` (the `run.sh` flag for the runner: `--rebuild runner` or
`--recreate runner`), `disk_gb_needed` and `runner_files`. The runner reads
`config/pi-models.generated.json` and its other files from its image, not from the worktree,
so a recreate after such a change runs the release branch's catalog, not the branch's.

Before the deploy, check each condition; one that fails means every case is `not_run`, the
step ends, and the draft report gets `real_run.not_run_reason` with that reason:

- Free disk, `df -BG --output=avail / | tail -1`: at least `disk_gb_needed` GB, which is 3 GB
  when the deploy only recreates containers and 12 GB when it rebuilds the runner (else
  "disk: <n> GB free, <m> GB needed"). Measured on the dev box on 2026-12-02: a recreate writes almost nothing to disk.
  The runner image is about 7 GB; a rebuild after a `package.json` change writes about 2 GB of
  new layers (the pnpm install and the final layer), and a change of the harness install layer
  about 3 GB more, plus build cache. `model-sync-runner:before` keeps the old image until the
  restore.
- `uv run $SKILL/daily_state.py stack-check --release-branch <release_branch>` prints
  `refused: false` (else owner item `stack_refused`, with `branch_files` and `stack_files` in
  `detail`). It compares two pairs on the paths that change the running test stack (`paths` in
  its output): what the branch changes against `origin/<release_branch>`, and how the stack's
  `HEAD` (`$AGENTA_MODEL_CHECK_STACK_DIR`) differs from `origin/<release_branch>`. A stack that
  is behind or ahead of the release branch on these paths would get those changes from the
  merge.

  The paths are the files that the deploy of step 7 really uses, as `run.sh` picks them from
  `$AGENTA_MODEL_CHECK_RUNSH_ARGS`:

  - the migrations (`api/oss/databases/postgres/migrations`,
    `api/ee/databases/postgres/migrations`): the api container runs them on start, and a reset
    of the stack cannot undo them;
  - `hosting/docker-compose/run.sh`;
  - the compose file of the license and image flags
    (`hosting/docker-compose/<license>/docker-compose.<stage>.yml`) and each `--compose-file`:
    a recreate reads them;
  - the Dockerfiles that those compose files build (`context` plus `dockerfile`): a rebuild of
    the runner uses its Dockerfile.

  Other files under `hosting/` do not change the running stack, so they do not refuse the
  deploy: env examples (the stack reads its own env file, which is not in the repository),
  Kubernetes, Railway and the compose files of other editions and stages. The code that the
  containers bind-mount (api, services, the runner's `src`) is the point of the merge, so it is
  not on the list.

Deploy, run the cases, then put the stack back. `env $(...compose-unset)` keeps the session's
variables out of the containers:

```bash
cd "$AGENTA_MODEL_CHECK_STACK_DIR"
test -z "$(git status --porcelain --untracked-files=no)"   # not clean: every case not_run, owner item stack_not_clean
STACK_BEFORE=$(git rev-parse HEAD)
docker tag "$AGENTA_MODEL_CHECK_RUNNER_IMAGE" model-sync-runner:before   # only when deploy-mode prints runner rebuild
echo "$STACK_BEFORE" > "$AGENTA_MODEL_SYNC_HOME/stack-before"   # before the merge, so a crash right after it is restored
git merge --no-ff --no-edit <branch> || { git merge --abort; rm -f "$AGENTA_MODEL_SYNC_HOME/stack-before"; }   # conflict: every case not_run, owner item stack_merge_conflict
env $(uv run "$AGENTA_MODEL_SYNC_WORKTREE/$SKILL/daily_state.py" compose-unset) \
  bash ./hosting/docker-compose/run.sh $AGENTA_MODEL_CHECK_RUNSH_ARGS --recreate api --recreate services <runsh_runner>
curl -fsS --retry 12 --retry-delay 10 --retry-all-errors "$AGENTA_MODEL_CHECK_BASE/api/health"
```

Write `<runsh_runner>` as the value that `deploy-mode` printed. `compose-unset` keeps `HOME`,
`PATH` and the other variables of the shell: the compose files mount `${HOME}/.pi/agent` (the
Pi logins) into the runner.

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
if [ "$(git rev-parse HEAD^1)" = "$STACK_BEFORE" ] && [ -z "$(git status --porcelain --untracked-files=no)" ]; then
  git reset -q --hard "$STACK_BEFORE"
fi
if [ "$(git rev-parse HEAD)" = "$STACK_BEFORE" ] && [ -f "$AGENTA_MODEL_SYNC_HOME/stack-before" ]; then
  docker image inspect model-sync-runner:before >/dev/null 2>&1 \
    && docker tag model-sync-runner:before "$AGENTA_MODEL_CHECK_RUNNER_IMAGE" && docker rmi model-sync-runner:before
  env $(uv run "$AGENTA_MODEL_SYNC_WORKTREE/$SKILL/daily_state.py" compose-unset) \
    bash ./hosting/docker-compose/run.sh $AGENTA_MODEL_CHECK_RUNSH_ARGS --recreate api --recreate services --recreate runner \
    && curl -fsS --retry 12 --retry-delay 10 --retry-all-errors "$AGENTA_MODEL_CHECK_BASE/api/health" \
    && rm "$AGENTA_MODEL_SYNC_HOME/stack-before"
fi
```

The marker `stack-before` goes away only after the restored stack answers the health check, so a
failed restore is retried by the next run. When `HEAD` is neither `STACK_BEFORE` nor a merge on
top of it, another session changed the stack: do not reset; owner item
`stack_not_restored`. The restore never builds. Never push from the stack's worktree.

Cases (`harness,provider,model,route`). `daily_state.py cases` builds the list by these rules,
in this order, and cuts it at 20 cases. The cases after the 20th (`over_limit`) are not run:
list them in the pull request as `not_run` with reason "daily limit". `finish` counts them from
`real_run.cases`.

1. For each provider whose first recommended model changed: `pi_core,<provider>,<first model>,gateway`.
2. Each model that enters a recommended list (`added` in `recommended-changes.json`, providers
   in the order `openrouter`, `anthropic`, `openai`, `gemini`): `pi_core,<provider>,<id>,gateway`.
3. Each harness update of step 6: the `cases` of its `updates_needed` entry (Pi:
   `pi_core,openai-codex,openai-codex/<model>,subscription`; Codex and Claude: the gateway
   case, then the subscription case, of each new model).
4. Each model of rules 1 and 2 whose name is in `AGENTA_MODELS`: `pi_core,<provider>,<id>,direct`
   then `pi_core,agenta,google/<model>,builtin`. Only `gemini/<model>` matches
   `google/<model>`; an OpenRouter id such as `openrouter/google/<model>` does not. The `direct`
   route uses the runner's own environment key, and no Agenta credential. It is not the
   user's vault key with the gateway off. When the runner has no key for the provider, the
   case is `not_run` with reason "runner has no key for <provider>".
5. Each recommended model whose facts changed (`changed` in `catalog-changes-step3.json`):
   `pi_core,<provider>,<id>,gateway`.
6. Each model held out by `--exclude` (`excluded` in `recommended-changes.json`):
   `pi_core,<provider>,<id>,gateway`. A pass ends its `model_run_failed` item: rerun step 4's
   `--apply` without that model in `--exclude`.

A case already in the list is not added again. A model in no recommended list gets no case. A
price-only change gets no case. Example: Gemini's list gains `gemini/gemini-4-carbon` (in
`AGENTA_MODELS`) and OpenRouter's gains two models; the first models stay. The list is
`pi_core,openrouter,openrouter/a/b,gateway`, `pi_core,openrouter,openrouter/c/d,gateway`,
`pi_core,gemini,gemini/gemini-4-carbon,gateway` (rule 2, OpenRouter first by provider order),
then `pi_core,gemini,gemini/gemini-4-carbon,direct` and
`pi_core,agenta,google/gemini-4-carbon,builtin` (rule 4).

| Status | Rule |
| --- | --- |
| `pass` | The row goes in the real-run table. |
| `fail` | Rerun step 4's `--apply` with `--exclude <model id>` added: the model leaves `PROVIDER_DEFAULT_MODELS` only, and no model takes its place. Owner item `model_run_failed` with `model`. It stays out on the next days until a real run passes it. |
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

The commit and the push need Node.js 22.13 or newer and `gitleaks` on `PATH`: the pre-commit
hook runs `gitleaks` for the secret scan, and the pre-push hook runs `pnpm`, which refuses an
older Node.js. Check both before the commit. When the check fails, put the Node.js 22 `bin`
folder (for example `$HOME/.nvm/versions/node/<version>/bin`) and the folder of `gitleaks`
(for example `$HOME/go/bin`) first on `PATH` in each command of this step. When `gitleaks` is
not on the box, write that in `errors`; never skip the hooks.

```bash
SKILL=.agents/skills/sync-model-catalog; set -a; . ~/.agenta-model-check.env; set +a; : "${AGENTA_MODEL_SYNC_HOME:=$HOME/agenta-model-sync}" "${AGENTA_MODEL_SYNC_WORKTREE:=$AGENTA_MODEL_SYNC_HOME/worktree}"; cd "$AGENTA_MODEL_SYNC_WORKTREE"
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)' && command -v gitleaks
git add -A && git commit -m "<message>"
git push -u origin <branch>
test "$(git ls-remote --heads origin <branch> | cut -f1)" = "$(git rev-parse HEAD)"
```

For the rate card branch, end the env line with `cd "$AGENTA_MODEL_SYNC_WORKTREE-rate-card"`
instead. Always write the variable: the env file can set the worktree to another folder than
the default.

| | Catalog | Rate card |
| --- | --- | --- |
| Branch | `chore/model-catalog-<date>` | `fix/rate-card-<date>` |
| Title | `chore(sdk): model catalog update, <date>` (with a harness update: `feat(runner): model catalog update and <harness> <version>, <date>`) | `fix(api): rate card rows for <models> from <effective date>` |

New pull request: `gh pr create --repo Agenta-AI/agenta --base <release_branch> --head <branch> --title "<title>" --body-file $RUN/pr-body.md` (ready, not draft). Open
pull request: push the new commits, rewrite the body with
`gh api -X PATCH repos/Agenta-AI/agenta/pulls/<number> -F body=@$RUN/pr-body.md`, and add one
comment that starts with `🤖 _The AI agent says:_ ` and lists today's rows. Check that the body file
is not empty before each use. A table longer than 15 rows goes in the body inside a collapsed
block, so the reviewer can open it on the pull request page:

```markdown
<details><summary>Drafts: 8 models</summary>

| Day | Model | Label | Description | Cost | Intelligence | Speed | Source URL |
...
</details>
```

The body has a size limit of 65536 characters. When a table does not fit, put it in a comment
of the pull request and link that comment from the body. Never leave a table only in `$RUN`:
the reviewer cannot open it.

Open pull requests that touch the same files: list them with

```bash
gh pr list --repo Agenta-AI/agenta --state open --limit 200 --json number,title,baseRefName,files \
  --jq '.[] | select([.files[].path] | any(. == "sdks/python/agenta/sdk/agents/capabilities.py" or . == "sdks/python/agenta/sdk/utils/assets.py" or (startswith("sdks/python/agenta/sdk/agents/data/")) or . == "api/oss/src/core/gateways/llms/catalog.py" or . == "services/runner/package.json")) | "\(.number) \(.baseRefName) \(.title)"'
```

It checks pull requests into every base, also `main`. Leave out this pull request itself.

Catalog pull request body. Keep the rows of earlier days; the Day column tells them apart.

```markdown
Daily model catalog update. Sources: pi-ai <version> (integrity <hash>), models.dev read <date>,
OpenRouter ranking read <date>, npm harness versions read <date>.

## Needs your approval

(One line per decision: each owner item of this run, each price change, each first model that
changes, each model that leaves a recommended list (`removed` in `recommended-changes.json`,
with the provider), and each model the real-run check did not prove.)

### First default (the model a new agent starts with): before -> after
| Provider | Before | After | Why |

### Prices
| Day | Model | Field | Before | After | Source | Note |

### Recommended models
| Day | Provider | Before | After | Rule |

## Changes
| Day | Change | Model or file | Detail |

## Models a harness update drops
| Day | Model | Still served | What a saved agent gets |

## Drafts (written by the session, check the text)
| Day | Model | Label | Description | Cost | Intelligence | Speed | Source URL |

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
  "changes": { "models_added": 0, "models_removed": 0, "prices_changed": 0, "harness_updates": [] },
  "owner_items": [ { "kind": "held_price", "subject": "<model id>: price held", "detail": "<values>" } ],
  "real_run": { "cases": 19, "not_run_reason": "disk: 2 GB free, 3 GB needed" },
  "details": [ { "title": "Installed Pi prices", "path": "<file>", "count": 0 } ],
  "errors": []
}
```

`action` is `opened`, `updated` or `unchanged`; `number` is required. `models_added` and
`models_removed` count catalog models (step 3 `added` and `removed`), not recommended lists.
`real_run.cases` is the `count` that `daily_state.py cases` printed in step 7 (0 when the list
was empty); it is required unless `errors` is not empty. `real_run.not_run_reason` is the
reason when step 7 ran no case although the list was not empty. `details` names each long table
that is only in a file of `$RUN`. `errors` holds each failed command and its last error line.
Then:

```bash
uv run $SKILL/daily_state.py finish --report $RUN/report-draft.json [--dry-run]
```

`finish` derives the outcome (`error` when `errors` is not empty or a job worktree has work that
is not pushed, then `dry_run`, `pr_opened`, `pr_updated`, else `no_change`), reads the real-run
counts, the recommended list changes, the installed Pi price differences and the npm versions
from the step outputs in `$RUN`, writes `runs/<date>/report.json` and `report.md`, updates
`state.json` (not in a dry run), and prints `report.md`. The session's last message is that
`report.md`, unchanged.

`finish` writes these parts itself; the session does not add them to the draft:

- The cases of `real_run.cases` that have no result are `not_run`. When the reason is not the
  daily limit, `finish` adds the owner item `run_check_skipped` with the count and the reason,
  so the owner sees which share of today's models no real run proves.
- Under "Needs your decision": each first model that changes, with its `first_reason`, and
  each model that leaves a recommended list, per provider (from `recommended-changes.json`).
- Every open owner item stays until today's data resolves it (see State file).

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
| `start` exits with an `error` (no release branch, or the release branch lacks a file of the job) | Outcome `error`, with that line in `errors`. |
| `$SKILL/daily.md` is missing in the job worktree | Outcome `error`. |
| Step 7 cannot run (disk, `stack-check` refused, stack not clean, merge conflict) | Every case `not_run`; `real_run.not_run_reason` in the draft. The pull request still opens and names the models no real run proves. |
| A merge conflict on the catalog branch | `git merge --abort`; outcome `error`; owner item `merge_conflict`. |
| A test that a list change breaks, other than a LiteLLM id | Outcome `error`. |
| A script fails | Outcome `error` with the command and its last error line in `errors`. |
