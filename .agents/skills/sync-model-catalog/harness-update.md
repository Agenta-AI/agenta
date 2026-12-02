# Harness update checklist

Follow this when `check_harness_versions.py` lists a harness under `updates_needed`, inside the
daily pull request branch. One harness per commit, so each can be reverted alone. `$RUNNER` is
`services/runner` in the worktree, `$SKILL` and `$RUN` are as in `daily.md`, and `$CACHE` is
`$AGENTA_MODEL_SYNC_HOME/cache`. Call the pinned
version OLD and the version `updates_needed` names NEW.

| Harness | Packages to move together |
| --- | --- |
| Pi | `@earendil-works/pi-coding-agent` and the alias `pi-coding-agent-pi-ai` (`npm:@earendil-works/pi-ai@NEW`); `pi-acp` only when step 1 finds a removed or renamed RPC command or event |
| Codex | `@agentclientprotocol/codex-acp` and `@openai/codex` (`runtimeAgentPins`); `@openai/codex` must satisfy the range codex-acp NEW declares |
| Claude Code | `@agentclientprotocol/claude-agent-acp` (it bundles `@anthropic-ai/claude-agent-sdk`) |

## 1. Read what changed

- [ ] Unpack both versions. For each package of the table, with `V` each of OLD and NEW:
      `D=$CACHE/npm/$(echo <package> | tr / _)/V && mkdir -p $D && tar -xzf "$D/$(npm pack <package>@V --pack-destination $D | tail -1)" -C $D`
      (the package is then in `$CACHE/npm/<package with / as _>/V/package`; one folder per package
      and version, so two packages of the same version do not share a folder).
- [ ] Read the changelog lines between the two versions that can break the runner:
      `awk '/^## \[NEW\]/,/^## \[OLD\]/' $CACHE/npm/@earendil-works_pi-coding-agent/NEW/package/CHANGELOG.md | grep -n -i -E 'breaking|removed|renamed|rpc|models\.json|openai-codex'`.
      (Pi's pi-ai changes are in the pi-coding-agent changelog.)
- [ ] For each hit, grep `$RUNNER/src`, `$RUNNER/scripts` and `$RUNNER/images` for the named API or
      setting, and act on each use.
- [ ] Pi: `pi-acp` drives `pi --mode rpc`. A removed or renamed RPC command or event means a
      `pi-acp` update too.
- [ ] Node engines: the `engines.node` of NEW and of new lockfile entries must be met by the
      runner image (`FROM` line of `$RUNNER/docker/Dockerfile.gh`) and the Daytona base image.

## 2. Pins

- [ ] `$RUNNER/package.json`: the versions in the table above.
- [ ] Codex: the `PIN:` lines and `--agent-process-version` in `$RUNNER/docker/Dockerfile.gh` and
      `Dockerfile.dev`.
- [ ] `$RUNNER/images/sandbox/daytona/build_snapshot.py` (`PI_VERSION`, `PI_ACP_VERSION`,
      `CODEX_ACP_VERSION`, `CLAUDE_ACP_VERSION`) and the install lines of that folder's
      `README.md`.
- [ ] Pi: `PINNED_PI_VERSION` in `$RUNNER/src/engines/sandbox_agent/daytona.ts`.
- [ ] `cd $RUNNER && npx vitest run --project unit tests/unit/harness-pins.test.ts` lists every pin
      that still differs.

## 3. Patches

- [ ] For each file in `$RUNNER/patches/` named for a package that moves: dry-run it on NEW
      (`patch -p1 --dry-run` inside the unpacked NEW package). Clean: `git mv` the file to the NEW
      name and update the `patchedDependencies` key and path in `package.json`. Not clean:
      `pnpm patch <package>@NEW`, redo the hunks by hand, `pnpm patch-commit`. When upstream now
      has the patched behavior, delete the patch and its `_patchedDependenciesComment` sentence.
- [ ] Pi, after step 4: the OpenRouter cost patch `$RUNNER/src/tools/pi-provider-cost-patch.json`.
      Set `cli.bundlePath` to the chunk that
      `ls $RUNNER/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/openai-completions-*`
      shows, and `piVersion` to NEW. Rewrite the fixtures from the installed Pi:
      `(cd $RUNNER && npx tsx scripts/cut-pi-cost-patch-fixtures.ts)`. Then
      `(cd $RUNNER && npx vitest run --project unit tests/unit/pi-provider-cost-patch*.test.ts)`.
      An anchor that is no longer found exactly once fails there: a stop rule.
- [ ] Codex: the approval patch anchors in `$RUNNER/scripts/patch-codex-acp-approvals.ts`, checked
      by `tests/unit/codex-acp-patch.test.ts`.

## 4. Install

- [ ] `cd $RUNNER && pnpm install`, then `pnpm install --frozen-lockfile`. In the lockfile diff,
      only the moved packages and their own dependencies change.

## 5. Model lists that follow the harness

- [ ] Pi: no runner model entry is written for a model NEW carries (the registration plan reads
      `config/pi-models.generated.json`); `PI_SUBSCRIPTION_MODELS["openai-codex"]` in
      `capabilities.py` lists the new `openai-codex` models.
- [ ] Codex: add the new `list` presets to `codex_models.curated.json` in priority order (job 4 of
      `SKILL.md`); `CODEX_MODELS` reads that file.
- [ ] Claude: job 2 of `SKILL.md`. Set `resolved_id` on each tier alias that now runs another
      model; `test_build_snapshot.py` fails until the model grep in `build_snapshot.py` matches.
- [ ] Description and ratings of each new entry are drafts (the pull request's drafts table).

## 6. Saved agents keep working

A saved agent names a model id. After the update it must still run.

- [ ] List the model ids OLD offers and NEW does not. Pi:
      `uv run $SKILL/pi_dropped_models.py OLD NEW --out $RUN/pi-dropped.json` (pi-ai versions;
      by Agenta provider, `openai-codex` separate; `still_served` from OpenRouter's public list,
      null for other providers). Codex: `codex_bundled_models.py` on both binaries. Claude:
      `probe_claude_models.mjs` on both SDKs.
- [ ] Pi: a dropped id keeps running because the runner registers its retired entry from
      `config/pi-models.generated.json`. The test "registers a retired model for a saved agent
      once the installed Pi drops it" in `sandbox-agent-pi-model-registration.test.ts` checks this
      rule for one model. Do not add a test per model, and never commit a temporary test.
- [ ] Codex and Claude: a dropped id must still map to a model the build offers
      (`CLAUDE_TIER_ALIASES` in `model.ts`; Codex: a dropped preset is a stop rule, ask the owner).
- [ ] List every dropped id in the pull request ("Models a harness update drops"), with
      `still_served`. An id the provider no longer serves fails on any build and needs no mapping.

## 7. Snapshot recipe

- [ ] Bump `$RUNNER/config/sandbox-recipe.json` `version` by one, unless this pull request already
      bumped it (one bump per release branch; check
      `git diff origin/<release_branch> -- services/runner/config/sandbox-recipe.json`).
- [ ] From `$RUNNER/images/sandbox/daytona`: regenerate the fingerprint, then run the snapshot tests:
      `uv run --with pytest --with 'daytona<2' python -c "import json, test_recipe_fingerprint as t; open('sandbox-recipe-fingerprint.json', 'w').write(json.dumps({'fingerprint': t.recipe_fingerprint()}, indent=2) + '\n')"`
      and `uv run --with pytest --with 'daytona<2' python -m pytest -q test_recipe_fingerprint.py test_build_snapshot.py`.
- [ ] Do not build the snapshot. Building it in every Daytona account is a release step.

## 8. Checks

- [ ] `(cd $RUNNER && pnpm build:extension && pnpm typecheck && pnpm test)`. A test that fails only
      under load passes when run alone (`npx vitest run --project unit <file>`); name it in the
      pull request. A test that names a model id NEW dropped: change the id in that test to a
      model NEW carries for the same provider. Any other failure is a stop rule.
- [ ] Disk: `df -BG --output=avail / | tail -1` must show at least 12 GB, the same as a runner
      rebuild in step 7 of the daily job (the image is about 7 GB, and a harness update rebuilds
      about 5 GB of its layers, plus build cache). Less: skip the build and write "image build
      not run: disk" in Not covered. A skipped build is not a failed check.
- [ ] `docker build -f docker/Dockerfile.gh -t model-sync-runner:check .` from `$RUNNER` (the build
      runs the patch scripts and fails on anchor drift). For Pi, check the version in the image:
      `docker run --rm --entrypoint sh model-sync-runner:check -c 'node_modules/.bin/pi --version'`.
      Then `docker image rm model-sync-runner:check`.
- [ ] The real-run check of the daily job, on the stack running this branch, for each route of the
      updated harness (daily job step 7).

Any failed check other than the real-run check is a stop rule: revert this harness's commit
(`git revert --no-edit <commit>` when it is committed, else `git checkout --` on every path the
harness update changed: `services/runner` and, for Pi, `PI_SUBSCRIPTION_MODELS` in
`sdks/python/agenta/sdk/agents/capabilities.py`, which the other catalog changes of the day may
also touch, so restore only that block), keep
the rest of the pull request, and report the failed check as an owner item of kind
`harness_update_failed`. Run the other checks before the real-run check, so the revert happens
before the stack tests the pull request. A failed case of the real-run check follows step 7 of
the daily job instead: the model leaves the recommended list and the owner item has kind
`model_run_failed`. The harness commit stays, because the case failed for one model and not for
the whole update. Test the stack again after any revert.

## 9. Version skew

The API, the agent service and the runner deploy separately. The pull request body uses the
standard text of the daily job's template ("Version skew"), with the routes filled in: for a Pi
update, the local ChatGPT subscription route (`openai-codex`) is the one where a model the old
build lacks fails, because a local subscription run writes no `models.json`; for Codex and
Claude, every route of that harness.

A new recipe version is a new snapshot name, which must exist in every Daytona account before
the new runner deploys. The template's "Release steps" names it.
