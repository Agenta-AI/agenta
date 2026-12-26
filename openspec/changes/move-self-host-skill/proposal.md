# Move the self-host skill into this repository

Status: approved on December 26, 2026. Sections 1 to 4 of `tasks.md` are one pull request; section 5 follows when that pull request is on `main`. The evidence is from `main` at `24966bcec2` and `agenta-skills` at `3464081` (December 25, 2026).

## Why

The `self-host-agenta` skill lets a coding agent install Agenta for a user. The README, the docs and the website all tell people to install it. The skill lives in a different repository (`Agenta-AI/agenta-skills`), so a pull request that changes self-hosting here cannot update it, and nothing reminds the author that it exists.

The skill has drifted. Its last content change was on September 7, 2026. Today it tells users to pin `AGENTA_WEB_IMAGE_TAG`, which no longer exists. Its list of secrets to replace leaves out `AGENTA_ADMIN_KEY` and `AGENTA_MAINTENANCE_KEY`, and the API refuses to start without them. Two pull requests that correct or extend the skill have been open there since September and November.

## What Changes

- Move `self-host-agenta` to `skills/self-host-agenta/` in this repository, correct it against the current code, and replace what it copies from the docs with links.
- Change the install command everywhere we publish it, from `npx skills add Agenta-AI/agenta-skills` to `npx skills add Agenta-AI/agenta/skills/self-host-agenta`.
- Add a rule to the root `AGENTS.md`: a pull request that changes how people self-host Agenta updates the skill in the same pull request. Extend the `keep-docs-in-sync` and `update-public-surfaces` skills so their searches cover `skills/`. Correct the `keep-docs-in-sync` search, which skips every published docs page today.
- Replace the skill in `agenta-skills` with a short notice that gives the new command, then archive that repository.
- Do not move `build-agent`, the second skill in the old repository (question 1 in the design).

## Capabilities

### New Capabilities

- `self-host-skill`: where the public self-hosting skill lives, how people install it, how it stays correct, and what happens to people who use the old repository.

### Modified Capabilities

None.

## Impact

- New: `skills/self-host-agenta/` (6 Markdown files).
- Agent instructions: `AGENTS.md`, `.agents/skills/keep-docs-in-sync/SKILL.md`, `.agents/skills/update-public-surfaces/SKILL.md`.
- Install command, 10 files: `README.md`, `README.cn.md`, `README.ja.md`, `README.kr.md`, `sdks/python/README.md`, `docs/docs/self-host/00-overview.mdx`, `docs/docs/self-host/01-quick-start.mdx`, `web/website/src/components/landing/SelfHost.astro`, `web/website/src/lib/productSelfHost.ts`, and `web/website/src/content/posts/best-open-source-ai-agent-platforms.mdx`.
- Corrections to published pages: `deploy/01-deploy-remotely.mdx`, `agents/02-daytona.mdx` and `reference/01-configuration.mdx` under `docs/docs/self-host/`, and the Docker Compose tab in `web/website/src/lib/productSelfHost.ts`.
- Outside this repository: `Agenta-AI/agenta-skills`.
- Comments only: the Daytona snapshot version in `hosting/`. No change to how the API, the runner, the compose files or the Helm chart work.
