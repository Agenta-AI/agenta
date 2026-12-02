# Harness update checklist

Follow this when `check_harness_versions.py` lists a harness under `updates_needed`, inside the
daily pull request branch. One harness per commit, so each can be reverted alone. `$RUNNER` is
`services/runner` in the worktree. `$CACHE` is `$AGENTA_MODEL_SYNC_HOME/cache`. Call the pinned
version OLD and the version `updates_needed` names NEW.

| Harness | Packages to move together |
| --- | --- |
| Pi | `@earendil-works/pi-coding-agent` and the alias `pi-coding-agent-pi-ai` (`npm:@earendil-works/pi-ai@NEW`); `pi-acp` only when step 2 says so |
| Codex | `@agentclientprotocol/codex-acp` and `@openai/codex` (`runtimeAgentPins`); `@openai/codex` must satisfy the range codex-acp NEW declares |
| Claude Code | `@agentclientprotocol/claude-agent-acp` (it bundles `@anthropic-ai/claude-agent-sdk`) |

## 1. Read what changed

- [ ] `npm pack <package>@NEW` and `<package>@OLD` into `$CACHE`, unpack each into its own folder.
- [ ] Read the changelog from NEW down to OLD. Grep the range for `removed`, `renamed`,
      `breaking`, `RPC`, `models.json`, `openai-codex`, `cost`, `extension`, `settings`, `Node`.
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
- [ ] Pi: the OpenRouter cost patch `$RUNNER/src/tools/pi-provider-cost-patch.json`. Update
      `cli.bundlePath` (the chunk file name changes on most releases) and `piVersion`; check each
      anchor occurs exactly once in NEW; update the byte-exact fixtures in
      `tests/unit/pi-provider-cost-patch.test.ts`.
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

- [ ] List the model ids OLD offers and NEW does not. Pi, per provider:
      `uv run python -c "import sys; sys.path.insert(0, '.agents/skills/sync-model-catalog'); from generate_pi_catalog import download_package, chat_entries; ids = lambda v: {p: {e['id'] for e in es} for p, es in chat_entries(download_package(v)[1]).items()}; old, new = ids('OLD'), ids('NEW'); print({p: sorted(old[p] - new[p]) for p in old if old[p] - new[p]})"`
      (OLD and NEW are pi-ai versions). Codex: `codex_bundled_models.py` on both binaries.
      Claude: `probe_claude_models.mjs` on both SDKs.
- [ ] Pi: for one dropped id per provider, the registration plan writes its full entry (price and
      context window, not only `id`) and NEW's `ModelConfig.load` accepts it. The test
      "registers a retired model for a saved agent once the installed Pi drops it" in
      `sandbox-agent-pi-model-registration.test.ts` checks one model this way; copy it for the sample.
- [ ] Codex and Claude: a dropped id must still map to a model the build offers
      (`CLAUDE_TIER_ALIASES` in `model.ts`; Codex: a dropped preset is a stop rule, ask the owner).
- [ ] A dropped id the provider itself no longer serves is listed in the pull request; it fails on
      any build and needs no mapping.

## 7. Snapshot recipe

- [ ] Bump `$RUNNER/config/sandbox-recipe.json` `version` by one, unless this pull request already
      bumped it (one bump per release branch; check `git diff origin/<release> -- $RUNNER/config`).
- [ ] From `$RUNNER/images/sandbox/daytona`: regenerate the fingerprint, then run the snapshot tests:
      `uv run --with pytest --with 'daytona<2' python -c "import json, test_recipe_fingerprint as t; open('sandbox-recipe-fingerprint.json', 'w').write(json.dumps({'fingerprint': t.recipe_fingerprint()}, indent=2) + '\n')"`
      and `uv run --with pytest --with 'daytona<2' python -m pytest -q test_recipe_fingerprint.py test_build_snapshot.py`.
- [ ] Do not build the snapshot. Building it in every Daytona account is a release step.

## 8. Checks

- [ ] `cd $RUNNER && pnpm build:extension && pnpm typecheck && pnpm test`. A test that fails only
      under load passes when run alone (`npx vitest run --project unit <file>`); name it in the
      pull request.
- [ ] `docker build -f docker/Dockerfile.gh -t model-sync-runner:check .` from `$RUNNER` (the build
      runs the patch scripts and fails on anchor drift). For Pi, check the version in the image:
      `docker run --rm --entrypoint sh model-sync-runner:check -c 'node_modules/.bin/pi --version'`.
      Then `docker image rm model-sync-runner:check`.
- [ ] The real-run check of the daily job, on the stack running this branch, for each route of the
      updated harness (daily job step 7).

Any failed check other than the real-run check is a stop rule: revert this harness's commit, keep
the rest of the pull request, and report the failed check as an owner item of kind
`harness_update_failed`. Run the other checks before the real-run check, so the revert happens
before the stack tests the pull request. A failed case of the real-run check follows step 7 of
the daily job instead: the model leaves the recommended list and the owner item has kind
`model_run_failed`. The harness commit stays, because the case failed for one model and not for
the whole update. Test the stack again after any revert.

## 9. Version skew

The API, the agent service and the runner deploy separately. In the pull request body, state for
each mixed combination what happens:

| API and agent service | Runner | What to state |
| --- | --- | --- |
| new | old | The catalog lists the new models; the old runner offers them on routes where the old build or the runner file covers them. Name the routes where a run fails with the old build. |
| old | new | The old catalog lists fewer models; every listed model runs on the new build. |

A new recipe version is a new snapshot name, which must exist in every Daytona account before
the new runner deploys. Name it in the pull request's release steps.
