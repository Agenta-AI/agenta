---
name: write-whats-new
description: Write the in-app "What's new" copy and the matching docs changelog entry for an Agenta release, the way Mahmoud approves it the first time. Covers the title, the summary, lists of models, improvements and fixes, what to leave out, and the cover picture. Use when writing or reviewing a changelog entry for a version, the What's new dialog text, or release notes that people read in the app.
---

# Write the What's new copy

The "What's new" dialog in `/m` (`web/mobile/src/features/education/WhatsNewDialog.tsx`) opens on
Home when a release came out that the browser has not seen. Its text comes from the docs
changelog entries in `docs/blog/entries/*.mdx`: the `<Summary>` block, the `improvements` and
`fixes` lists in the frontmatter, and the `cover` field. `pnpm generate:releases` in `web/`
builds `web/packages/agenta-navigation/src/releases/changelog.json` from them. Do not hand-edit
that file.

The procedure for the docs page itself (slug, frontmatter, `<Summary>`, `{/* truncate */}`, the
full write-up) is in the `create-changelog-announcement` skill. This skill sets how the text
reads.

## Write for the person who uses the app

- Say what the person can now do, and why it helps them. Do not describe how it works inside.
  Before: "The runner reuses local tool binaries and a harness capability probe."
  After: "Agent chats start faster."
  Say the value as well as the mechanism. Before: "Your agents can now share files. Create a
  drive in Settings > Drives and attach it to each agent that needs its files." After (approved
  for v0.133.0) adds: "This gives your agents a common context: the same documents, data and
  instructions, kept in one place."
- Use the names the app shows: screen names, button labels, model names as the model picker
  shows them. Bold a button or screen name: **Settings**, **Builder**.
- Leave out internal names: runner, harness (Pi, Codex, Claude Code as a harness), spans,
  baggage, Composio, library names such as pypdf, ids, env vars.
- Call the builder "the builder agent" the first time, then "the builder".
- Do not describe UI mechanics that people see anyway, such as "each change shows as a card".
- Mahmoud's own description of a feature, when he gives one, is the source. Keep his framing and
  his order; rewrite only the words.

## Lead sections: what it is, how it works, why it helps

Each lead feature gets one section. Open it with two or three sentences that say what the
feature is, how it works in one line, and why it helps the person. Then, only if needed, a short
list of what is new. Do not tour the screens, list the entry points or name buttons.

Before (rejected for v0.133.0, "badly explained" and "why is a detail here"):

> Every way to create an agent now opens the builder. It sets the agent up with you, asks before
> each step, tests the agent and ends with next steps.
>
> - A request you type in onboarding or on **Home**, a template, and **Start from scratch** all
>   open the builder.
> - It tests the agent in a test session that you can follow next to the chat.
> - It ends with **Next steps**, such as **Test it**, **Open agent** and **Connect a channel**.

After (approved):

> We improved how you create agents. New agents are now built with the builder agent by default.
> The builder is an agent we tuned for one job: helping you build agents. It knows Agenta, it
> knows how to build good agents, and it knows your workspace, so it gets better with each agent
> you build. It tests the new agent with you and improves it until it works the way you want.

When a release gives an existing feature new abilities, say so plainly and list them, one ability
per line, each with its reason when it is not obvious. Approved example (v0.133.0):

> We also added new capabilities to the builder. It can now:
>
> - create schedules and triggers, so the agent runs on its own
> - ask you for the secrets the agent needs
> - write starter files for the agent
> - create shared drives and attach them to agents

## The parts of one entry

1. **Title.** What the person gets, in plain words. The timeline row in the dialog shows about
   26 characters, so put the meaning in the first words. Examples that were approved:
   "Meet the builder agent", "New models for your agents",
   "Discord, Microsoft Teams and localization".
2. **Summary.** One or two short paragraphs. Start with what changed for the person, then where
   to find it, then what it can do. A closing line such as "We will keep making it better" is
   fine for a new feature. When a release has several lead features, give each one its own
   paragraph. Never join two features in one paragraph: "Every way to create an agent now opens
   the builder ... API keys are also split in two" was rejected as "two different things".
3. **Lists, not sentences, for many names.** When a release adds models, list each model on
   its own line, grouped by how the person pays for it:
   - "Built-in models, paid with your Agenta credits like the other built-in models. You need
     no key of your own:" then the list.
   - "With your own provider key or subscription:" then the list.
   Write the full model name ("Claude Fable 5.2", "GPT-6.2 Sol"). Never name the harness.
4. **Improvements and fixes.** One line each, with an area label (Agents, Automations,
   Sessions, Integrations, Phone). Say what the person sees. A change that makes something
   work as it should is a fix, not an improvement (for example "Codex now asks before it edits
   a file when the tool policy says to ask").
   Drop every line that only restates the summary or a lead section (for v0.133.0: the drive
   settings and attach lines, the builder creation and new-ability lines, the API keys line, and
   the web search and **Ask** lines that "Also new" covers). Keep smaller improvements of a lead
   feature that the sections do not mention, such as "Swap with the chat moves between the
   builder page and the agent's own page".
5. **Thank you.** Thank outside contributors in a short "Thank you" section after "Also new"
   and before the self-hosting notes, not as a bullet inside another list.

## Leave out

- Dependency and security version bumps ("Updated Next.js and Hono"). They are not useful to
  the reader.
- Features that have no place in the app's screens yet. Announce them when the UI ships. (Shared
  drives shipped in v0.129.0 without a UI, so no entry named them until v0.133.0 added
  **Settings > Drives**.)
- Small setting removals that nobody asked for (for example removed developer switches).
- Self-hosting upgrade steps. They stay in the full docs page, not in the summary.

## Cover

Every new entry gets a cover above its title. Mahmoud likes covers. Build them from pictures the
app already has, never from new art:

- Channel logos from `web/packages/agenta-settings-ui/src/channels/icons.tsx`
  (Slack, Telegram, WhatsApp, Discord, Teams).
- Model provider logos from `web/packages/agenta-ui/src/icons/llm-icons/` (Gemini, Anthropic, OpenAI,
  Mistral and others), next to chips with the model names.
- The builder's ribbon animation (`web/mobile/src/features/builder-page/hero/`).
- Language names as chips, each in its own language.

Set the cover in the entry's frontmatter (`cover: channels`, `models`, `builder`, ...). A demo
video (`streamVideoId`) replaces the cover when the entry has one. A new kind of cover needs one
small component in `web/mobile/src/features/education/`.

## Review before you show Mahmoud

- Put the dialog on an artifact page, today and proposed side by side, with the real `/m`
  tokens, so he can comment per entry. Count the title characters and mark the ones the
  timeline cuts.
- Read each line as a user who has never seen the code. If a line needs the code to make sense,
  rewrite it or drop it.
- Check each claim against the code or the PR. For example, do not say the builder "creates
  automations" while its instructions say it cannot.
