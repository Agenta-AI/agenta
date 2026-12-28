# Contributor Guide

This is a monorepo. Agent and contributor instructions are organized in layers so the
always-loaded set stays small. This root file holds only cross-cutting rules. Area
conventions live in nested `AGENTS.md` files and in skills. See
[How agent instructions are organized](#how-agent-instructions-are-organized) at the
bottom.

## Repo map

- `web/` — frontend. The app is `web/mobile` (served at `/m`); shared code is the
  `@agenta/*` packages in `web/packages`. The old desktop app (`web/oss`, `web/ee`) is
  deleted. See `web/AGENTS.md` and `web/mobile/AGENTS.md`.
- `api/` — FastAPI backend (OSS + EE + entrypoints). See `api/AGENTS.md`.
- `hosting/` — docker-compose, railway, local dev stack. See `hosting/AGENTS.md`.
- `clients/`, `sdks/` — SDKs and client codegen.
- `docs/` — documentation (Docusaurus).
- `examples/`, `services/` — example apps and supporting services.
- `skills/` — skills we publish to users. Skills for contributors are in `.agents/skills/`.

## Where conventions live

- Frontend (imports, state, data fetching, styling, React, Fern client): `web/AGENTS.md`;
  the mobile app's own rules: `web/mobile/AGENTS.md`.
- GitButler stacked branches (lane routing, recovery, PR bases): the `gitbutler-stacks` skill.
- API architecture (layering, domains, endpoints, exceptions, DTOs): `api/AGENTS.md`.
- Local dev stack run commands: `hosting/AGENTS.md`.
- Package vs app placement, `@agenta/*` packages, package unit tests: the
  `agenta-package-practices` skill.
- Testing: [docs/design/testing/README.md](docs/design/testing/README.md).
- Release notes and announcements: the `create-changelog-announcement` skill.
- Docs writing: the Diátaxis framework digest at `.agents/docs/diataxis/`, and the
  `write-docs` skill for Agenta style, voice, and structure.

## Language in responses

Write responses in ASD-STE100 (Simplified Technical English). Keep every technical
term the work needs: file names, symbol names, commands, error text, and the words
of the domain. Simplify the language around them, not the terms themselves.

- Write short sentences. Put one idea in each sentence.
- Use the active voice. Name who or what does the action.
- Use simple words. Do not use idioms, metaphors, or slang.
- Use one word for one thing. Do not change the word to add variety.
- Write an instruction as a command.

This rule is for responses. Code, comments, commit messages and committed documents
keep the conventions in their own sections.

## Branching and PRs with GitButler

This repo may be in GitButler workspace mode (current branch `gitbutler/workspace`).
If so, use the `but` CLI instead of raw `git branch`/`git commit`:

- `but status` shows lanes and unassigned changes; `but branch new <name>` creates a
  parallel lane; add `--anchor <parent-branch>` to stack on a parent.
- `but commit <branch> -m "..."` commits the uncommitted changes to that branch.
  On commit only gitleaks runs. On push, ruff, prettier, ESLint, types, i18n and
  gitleaks check the changed files as they are on disk, so uncommitted edits count;
  they do not reformat. Changes belonging to another lane's commits stay unassigned
  rather than being folded in.
- `but pr new` needs interactive forge auth; use `but push <branch>` then
  `gh pr create --head <branch> --base <parent-or-main>` instead. For stacked PRs,
  set `--base` to the parent branch so each PR shows only its own diff.
- **`but push` prints NOTHING on success.** It is not a confirmation — always verify
  the push landed by comparing SHAs:
  `git ls-remote --heads origin <branch>` vs `git rev-parse <branch>`. They must match.
- To update an already-committed file, `but absorb <path>` amends it into the right
  commit; force-push with `but push <branch> -f`.
- **Recovery:** `but oplog list` then `but oplog restore <sha>` rewinds the whole workspace
  (including uncommitted changes) to any prior snapshot. Take a `but oplog snapshot -m "..."`
  before anything risky.

Sync a lane by **rebasing on main, not by merging main into it** — merge commits between
branches collapse a GitButler series.

**Stacked branches have their own rules**, and they are the source of most `but` pain:
mis-routed hunks, dropped hunks, stale cliIds, collapsed series. Load the
`gitbutler-stacks` skill before doing any multi-lane work; do not improvise from these
basics.

## Before committing

- Frontend changes: run `pnpm lint-fix` within the `web` folder. Details: `web/AGENTS.md`.
- API or SDK changes: run `ruff format` then `ruff check --fix` within the SDK or API
  folder (from the repo root: `ruff format` then `ruff check`). Fix all errors before
  committing. Details: `api/AGENTS.md`.
- Theme changes: every value comes from `web/packages/agenta-ui/src/foundation/design/theme.config.ts`. See
  `web/DESIGN.md`, "Working with the system". `web/packages/agenta-ui/src/foundation/styles/theme/palette.ts`
  feeds only legacy generated files (`pnpm generate:tailwind-tokens` in `web`).

## Local dev loop (deploy + test)

From the repo root. **`load-env` must match the edition and image you deploy** — the env
file and the `run.sh` flags always agree:

- OSS + dev → `load-env hosting/docker-compose/oss/.env.oss.dev` + `run.sh --oss --dev`
- OSS + gh  → `load-env hosting/docker-compose/oss/.env.oss.gh`  + `run.sh --oss --gh`
- EE  + dev → `load-env hosting/docker-compose/ee/.env.ee.dev`   + `run.sh --ee --dev`
- EE  + gh  → `load-env hosting/docker-compose/ee/.env.ee.gh`    + `run.sh --ee --gh`

- `load-env <env-file>` — load env vars into the shell (pick the row above).
- `bash ./hosting/docker-compose/run.sh <flags> --build` — deploy to the local
  docker-compose stack (`--oss`/`--ee`, `--dev`/`--gh`; `--down` to stop, `--nuke` to drop
  volumes). Use the SAME edition/image as load-env.
- `cd <area> && py-run-tests` — run that area's tests, where `area` is one of
  `sdks/python`, `api`, or `services`
  (`py-run-tests` = `uv sync --locked && uv run --no-sync python run-tests.py`).
- Postgres is reachable locally with `username:password`; EE DB name is `agenta_ee_core`.
- Tests mint ephemeral accounts + API keys via the admin endpoint
  `POST /admin/simple/accounts/` (with `Authorization: Access AGENTA_ADMIN_KEY`,
  `create_api_keys/return_api_keys: true`). The dev stacks accept that key on the public
  port; an image stack (`--gh`) accepts it only on the private port, so test against `--dev`. Reuse the fixtures in
  `api/oss/tests/pytest/utils/accounts.py` (`foo_account`/`cls_account`/`mod_account` →
  `{api_url, credentials: "ApiKey ..."}`); do not hand-roll account creation.

## Environment config

- For API configuration, add new environment variables to `api/oss/src/utils/env.py` and
  consume them via the shared `env` object. Do not call `os.getenv(...)` directly for
  application config. Full detail: `api/AGENTS.md`.
- **Self-hosting changes update the self-host skill.** Users install `skills/self-host-agenta/`
  to set up Agenta. When a pull request changes how people self-host (an environment variable or
  its default, a required secret, a port, a compose service, a `run.sh` flag, a startup check, or
  a page under `docs/docs/self-host/`), search that folder for the old name or behavior and update
  it in the same pull request. Add a new step or a new startup error if a user will meet one.

## Testing

For comprehensive testing documentation, see
[docs/design/testing/README.md](docs/design/testing/README.md).

## Packs

- Hosting: [docs/packs/hosting.md](docs/packs/hosting.md)
- Testing: [docs/packs/testing.md](docs/packs/testing.md)

## PR instructions

- If the user provides you with the issue id, title the PR:
  `[issue-id] fix(frontend): <Title>` where `fix` is the type (fix, feat, chore, ci, doc,
  test, using better-branch) and `frontend` is the area, which could be API, SDK,
  frontend, docs, and so on.
- For the PR body (structure, before/after, what to cut), the `write-pr-description`
  skill has the full procedure and a worked example.

## How agent instructions are organized

This repo keeps the always-loaded instruction layer small and pushes scope-specific or
procedural guidance into layers that load on demand. All three tools we use (Claude Code,
Codex, Cursor) read this structure.

- **Root `AGENTS.md`** (this file): cross-cutting facts only. `CLAUDE.md` re-imports it so
  Claude Code reads the same content.
- **Nested `<dir>/AGENTS.md`** (`web/`, `web/mobile/`, `web/website/`, `api/`, `hosting/`, `docs/`):
  area conventions, loaded only when working in that directory. Each has a `CLAUDE.md`
  symlink so Claude loads it too.
- **Skills** (`.agents/skills/`, symlinked into `.claude/skills/`): procedures and heavy
  reference, loaded on demand. Discoverable by Codex (`.agents/skills`) and Claude (the
  symlink); the `SKILL.md` format is shared across tools.
- **Tool rules** (`.claude/rules/`, `.cursor/rules/`): none are checked in today. If you add
  one, keep it thin and path-scoped: point to the relevant `AGENTS.md`, do not duplicate it.

When adding a new instruction, put it at the lowest scope that fits and do not grow this
root file. Splitting a long file into `@import`s does not save context, so move content
down a level instead. The full model and rationale:
[docs/design/agents-md-compartmentalization/playbook.md](docs/design/agents-md-compartmentalization/playbook.md).
