# Tasks

Sections 1 to 4 are one pull request in this repository. Sections 2 and 3 can run at the same time as section 1. Section 5 starts only when that pull request is on `main`.

## 1. Move and correct the skill

- [x] 1.1 Copy `skills/self-host-agenta/` from `agenta-skills` at `3464081` in its own commit, so the next commits show each correction. Name the source commit in the message.
- [x] 1.2 Correct the problems in the design table. Link to the quick start for secrets, and use the current `.md` address for each docs link. Add a line that tells the agent to remove `.md` before it gives a link to the user. Name no snapshot version.
- [x] 1.3 Replace `troubleshoot.md` with a table from error text or symptom to docs page and section, plus entries 7 and 10. Tell the agent to search the page for the error text. Confirm for each removed entry that the docs page covers it. Update the references to entry numbers in the other files.
- [x] 1.4 Check every other variable, command, path and error text in the skill against the code. Give `docker compose` commands in the form that works from the folder the quick start uses.
- [x] 1.5 Replace the wording about "OSS", "EE" and "the open-source edition" with the plan names in `docs/docs/self-host/00-overview.mdx`, section "Editions" (Community, Registered, Enterprise). Keep `oss` where it is part of a path, a flag or a file name.
- [x] 1.6 Add one line that links to `agents/05-tools-and-triggers.mdx` for MCP servers on a private network. It replaces open pull request 25 in `agenta-skills`, because that page already has the content. Task 1.2 covers pull request 26.
- [x] 1.7 Remove the reference to the `build-agent` skill in `resources/test.md`.
- [x] 1.8 Bring in the changes of open pull request 27 in `agenta-skills` (`AGENTA_SERVICES_INTERNAL_URL`), read at its latest commit. The branch must already contain https://github.com/Agenta-AI/agenta/pull/9129, which adds the setting and its docs. Keep the new sanity check in `resources/test.md` and the matching line in `SKILL.md`. In `resources/decisions.md` and the troubleshooting table, link to the docs sections from that pull request, and include the symptom "a chat does not continue after an approval or a second message". Compare the result with pull request 27 and confirm that each fact is in the skill or on a linked page.

## 2. Agent instructions

- [x] 2.1 Add the rule from decision 4 to the root `AGENTS.md`, and add this line to its repo map: `skills/`: skills we publish to users. Skills for contributors are in `.agents/skills/`.
- [x] 2.2 In the search commands of `keep-docs-in-sync`, add `skills/` and `--include=*.mdx`. Search for `POSTGRES_PORT` to confirm that they find `docs/docs/self-host/reference/02-networking.mdx`.
- [x] 2.3 Add `skills/` to the table and the search command in `update-public-surfaces`.

## 3. Published pages

- [x] 3.1 Change the command in the four READMEs, `sdks/python/README.md`, and the two self-host docs pages.
- [ ] 3.2 Change it in `SelfHost.astro` (the visible text and the copied text), `productSelfHost.ts` and the blog post. Check both website terminals at phone width, because the new command is longer.
- [x] 3.3 Correct the `POSTGRES_PORT` step and the text above it in `docs/docs/self-host/deploy/01-deploy-remotely.mdx`.
- [x] 3.4 Change the Docker Compose tab in `productSelfHost.ts` to match the quick start: the number of keys and the `run.sh` command.
- [x] 3.5 Change the Daytona snapshot version from 8 to 10 in `agents/02-daytona.mdx` and `reference/01-configuration.mdx`. In `02-daytona.mdx`, add `git sparse-checkout add services/runner` before the build command, because the quick start clone does not contain the script. In `hosting/`, remove version 4 from the comments in the four example env files, delete the sample line in `kubernetes/helm/values.yaml`, and change `README.md` to say that the runner finds the snapshot without a setting.
- [x] 3.6 Search for `Agenta-AI/agenta-skills`. Only `docs/design/` and `openspec/` may still name it.

## 4. Test

- [ ] 4.1 Install the skill from the branch into an empty folder without prompts. Confirm that it is the only skill there.
- [ ] 4.2 Start a coding agent with no other Agenta context, on a machine or container with no earlier Agenta stack. Let it set up Agenta with the skill and the docs, sign up, and run one agent. Fix what stops it, then remove the stack.

## 5. Retire `agenta-skills` (after section 4 is on `main`)

- [ ] 5.1 Run the published command from an empty folder.
- [ ] 5.2 In `agenta-skills`, replace `self-host-agenta` with the notice, remove `build-agent` and `.claude-plugin/marketplace.json`, and point the README to this repository.
- [ ] 5.3 Run the old command and `npx skills update` on an earlier installation. Confirm that both deliver the notice.
- [ ] 5.4 Confirm that task 1.8 is done for the latest commit of pull request 27. Then close the open pull requests (8 on December 26, 2026) and the 3 open issues with a link to the new location.
- [ ] 5.5 Mahmoud archives the repository in its GitHub settings.
