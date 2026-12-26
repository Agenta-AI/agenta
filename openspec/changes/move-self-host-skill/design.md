# Design: move the self-host skill into this repository

## Context

### What exists today

`Agenta-AI/agenta-skills` holds two skills:

- `self-host-agenta` (6 files, about 38 KB) guides a coding agent through a Docker Compose installation: four decisions, the setup, tests, hardening and 14 known failures.
- `build-agent` (21 files, about 69 KB) builds an Agenta agent from a terminal through the API with shell scripts.

The old README also documents a Claude Code plugin marketplace as a second way to install them.

People install with `npx skills add Agenta-AI/agenta-skills`. When a coding agent runs this command there is no prompt, and the installer adds both skills. We checked this with `skills` 1.12.2.

### Where the skill is wrong today

| The skill says | The code or docs say |
| --- | --- |
| Pin `AGENTA_WEB_IMAGE_TAG` (`troubleshoot.md`, entry 11) | The variable is gone. It is `AGENTA_WEB_MOBILE_IMAGE_TAG` (`hosting/docker-compose/oss/env.oss.gh.example:19`). |
| Replace `AGENTA_AUTH_KEY`, `AGENTA_CRYPT_KEY`, the runner token and the store keys (`harden.md`, section 3) | The quick start also requires `AGENTA_ADMIN_KEY`, `AGENTA_MAINTENANCE_KEY`, `AGENTA_SERVICES_INTERNAL_KEY` and `SUPERTOKENS_API_KEY`, and generates the store keys with `store-keys.sh` (`docs/docs/self-host/01-quick-start.mdx`, steps 3 and 4). |
| Set `POSTGRES_URI_SUPERTOKENS` or SuperTokens fails to start (`troubleshoot.md`, entry 5) | SuperTokens now falls back to the bundled database (`hosting/docker-compose/oss/docker-compose.gh.yml`, service `supertokens`). |
| `POSTGRES_PORT` holds the bind address, as in `127.0.0.1:5432` (`harden.md`, section 1) | The compose file hardcodes `127.0.0.1` since `c59ee9bac4`, and `POSTGRES_PORT` holds only the port. |
| `https://docs.agenta.ai/self-host` is the source of truth (`SKILL.md`) | That address returns 404. The docs are now at `https://agenta.ai/docs/self-host/overview`. |
| Links to single pages, such as `docs.agenta.ai/self-host/configuration` | The pages moved. The old address returns an empty page that redirects in a browser, so an agent that reads it with `curl` gets no content. |
| Build the Daytona snapshot `agenta-agent-sandbox-v1` (`decisions.md`, section 3) | The runner used version 9 on that commit, and version 10 on the release branch a day later (`services/runner/config/sandbox-recipe.json`). |
| Compose services load an `env_file` (`troubleshoot.md`, entry 8) | No compose file has an `env_file` key now. |

This table is what we found in one reading. Task 1.4 checks the rest.

Some published pages are also wrong. The `POSTGRES_PORT` problem is on one docs page. `docs/docs/self-host/deploy/01-deploy-remotely.mdx` tells the reader to set `POSTGRES_PORT=127.0.0.1:5432`. With today's compose file, Docker Compose then stops with `invalid IP address: 127.0.0.1:127.0.0.1`. The Docker Compose tab on the website's self-host page (`web/website/src/lib/productSelfHost.ts`) says to set four keys and start with plain `docker compose`. The quick start needs eight keys and uses `run.sh`. Two docs pages (`agents/02-daytona.mdx` and `reference/01-configuration.mdx`) name version 8 of the Daytona snapshot, and comments in `hosting/` name version 4. A user who copies the name from the docs gets an older snapshot than the runner expects.

### How agent instructions load

The root `AGENTS.md` loads in every session. `hosting/AGENTS.md`, `docs/AGENTS.md` and `api/AGENTS.md` load only for work in those folders. A self-hosting change can start in any of `hosting/`, `docs/`, `api/` or `services/runner/`. The `keep-docs-in-sync` skill lists what to update with a code change, and it searches `docs/`, `AGENTS.md` files, `.claude/skills` and `.agents/skills`. Its `docs/` search reads only `.md` files, and all 810 pages under `docs/docs/` are `.mdx`. So an agent that follows it finds no published docs page.

## Goals / Non-Goals

**Goals**

- One pull request can change self-hosting and the skill together.
- An agent that changes self-hosting is told to update the skill.
- Every published install command installs the current skill, and only that skill.
- People who use the old repository find the new one.

**Non-Goals**

- New guidance in the skill, such as Kubernetes or license keys.
- A copy or mirror that keeps the old repository up to date.
- A change to the 36 internal skills in `.agents/skills`, except the search lists of `keep-docs-in-sync` and `update-public-surfaces`.

## Decisions

### Decision 1: the skill lives in `skills/self-host-agenta/`

| Option | Trade-off |
| --- | --- |
| **`skills/` at the root** | It separates the skill we publish to users from the skills our contributors use. The installer and people browsing GitHub both expect this folder. It adds one folder at the root. |
| `.agents/skills/` | No new folder, but the skill then loads in every contributor's session, and `.gitignore` needs two more exceptions. |
| `hosting/` or `docs/` | It sits near one source of change, but it is hard to find. |

### Decision 2: the install command names the folder

The command is `npx skills add Agenta-AI/agenta/skills/self-host-agenta`.

| Option | Trade-off |
| --- | --- |
| **`Agenta-AI/agenta/skills/self-host-agenta`** | It installs one skill and took 2 seconds in our test with a skill already on `main`. |
| `Agenta-AI/agenta --skill self-host-agenta` | It gives the same result but took 14 seconds. If someone drops the flag, a coding agent installs every internal skill of this repository into the user's project. |

The command reads `main`. `main` receives most changes when a release merges, so the skill describes the released version, the same as the docs and the website. A pull request that merges straight into `main` can put the skill slightly ahead of the released images.

### Decision 3: the skill points to the docs and does not copy them

The skill keeps what the docs do not have: the order of the conversation, the questions to ask, and the test levels. Where it repeats the docs, it links to the page instead. Less copied text means fewer places to update.

- The list of secrets to generate becomes a link to the quick start.
- `troubleshoot.md` (18 KB, almost half of the skill) becomes a short table that maps an error text or a symptom to a docs page and section. The docs already cover 10 of its 14 entries, and entries 5 and 8 describe compose files that no longer exist. Entries 7 and 10 stay, because the docs do not cover them.
- The Daytona snapshot version is not in the skill. The agent builds the snapshot with our script and leaves `AGENTA_RUNNER_DAYTONA_SNAPSHOT` unset.

The cost is one more page request when an installation fails. The configuration page is about 140 KB, so the skill tells the agent to search that page for the error text.

The docs site serves each page as Markdown at its current address (for example `https://agenta.ai/docs/self-host/quick-start.md`), so the skill links to that form. It also tells the agent to remove `.md` before it gives a link to the user.

### Decision 4: one rule in the root `AGENTS.md`

| Option | Trade-off |
| --- | --- |
| **One rule in the root file** | It loads in every session, which covers all four folders where such a change can start. It adds about seven lines to a file we keep short. |
| A rule in each of `hosting/`, `docs/`, `api/` and `services/runner/` | It keeps the root file short, but there are four copies to maintain. |

The text goes under "Environment config":

> **Self-hosting changes update the self-host skill.** Users install `skills/self-host-agenta/` to set up Agenta. When a pull request changes how people self-host (an environment variable or its default, a required secret, a port, a compose service, a `run.sh` flag, a startup check, or a page under `docs/docs/self-host/`), search that folder for the old name or behavior and update it in the same pull request. Add a new step or a new startup error if a user will meet one.

`keep-docs-in-sync` gets `skills/` and `.mdx` files in its search commands. `update-public-surfaces` gets `skills/` in its table of places and in its search command.

### Decision 5: the old repository keeps a notice, then we archive it

| Option | Trade-off |
| --- | --- |
| **Replace the skill with a notice, then archive** | The old command and `npx skills update` both deliver the notice, and the coding agent reads the new command in it. We tested the update path with a local copy. |
| Archive with the content as it is | Less work, but the old command keeps installing a wrong skill. Old blog posts, forks and earlier PyPI pages will show that command for years. |
| Delete the repository | The old command fails with no explanation. |

The notice keeps the skill name `self-host-agenta`, so the new skill overwrites it. We delete the plugin marketplace file there and do not add one here, because `npx skills` also supports Claude Code. Only the old README mentions the marketplace, and its one install command is for `build-agent`. A person who installed the plugin keeps the version they have.

## Decided questions

Mahmoud chose option A for both on December 26, 2026.

### Question 1: do we also move `build-agent`?

Nothing in this repository, the docs or the website tells people to use it. The old README lists it first, and a coding agent that runs today's published command installs it together with the self-host skill. It has not changed since July 6, 2026, and five pull requests and three bug reports about it are open. Its reference says the harness is always `claude`. Inside Agenta, a separate skill named `build-an-agent` does this job, and we maintain it here with tests. We have not run `build-agent` against the current API.

| Option | Trade-off |
| --- | --- |
| **A. Leave it behind (chosen)** | One skill to maintain. The old command stops installing it, so someone who builds agents from their terminal loses a published skill. The files stay in the Git history of the archived repository. |
| B. Move it too | It stays available. We must first test its 15 scripts against the current API, decide on five open pull requests, and then keep it correct with each API change. |

### Question 2: do we add a check besides the rule?

| Option | Trade-off |
| --- | --- |
| **A. The rule only (chosen)** | No new machinery. An agent or an outside contributor can still miss it. |
| B. A CI check that every environment variable in the skill exists in the example env files or the configuration page | It catches a renamed or removed variable. It would have caught two of the eight problems in the table above. It would also report valid variables that those files do not list, such as `AGENTA_STORE_PORT`. |
| C. An agent installs Agenta with the skill before each release | It finds errors in both the skill and the docs, but only on the path it installs (Docker Compose on one machine). It costs an installation and a test run for each release. |

## Risks / Trade-offs

- **Someone ignores the rule.** The skill can drift again. Decision 3 leaves less text that can go wrong, and question 2 has stronger options.
- **The new command fails before the release merges.** The skill, the docs and the website change in one pull request, so they reach `main` together. The old repository changes only after that.
- **The PyPI page changes later than the rest.** It updates with the next SDK release. Until then its old command delivers the notice.
- **The installer changes its short form.** `owner/repo/path` is in the installer's parser but not in its list of source formats. The full address `https://github.com/Agenta-AI/agenta/tree/main/skills/self-host-agenta` is documented and also works.

## Migration

1. Merge the pull request in this repository through a release.
2. When it is on `main`, run the new command from an empty folder.
3. Merge the notice in `agenta-skills`, and run the old command and `npx skills update` to confirm that both deliver it.
4. Close the open pull requests and issues there with a link, then archive the repository.

To go back, unarchive the old repository and revert both changes. No user data is involved.
