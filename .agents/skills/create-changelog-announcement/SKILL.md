---
name: create-changelog-announcement
description: Use this skill to write the release notes and the announcement of an Agenta release. It holds the rules for which release gets a changelog entry (a minor release is an announcement; a patch adds its lines to its minor's entry; a security fix gets its own entry), the approval step, and the procedure - the docs changelog entry, the regenerated in-app What's New data, the GitHub release highlights and the social kit. Use when the user mentions adding changelog entries, documenting new features, creating release notes, or announcing a release.
model: sonnet
user-invocable: true
---

# Create Changelog Announcement

This skill writes the release notes of an Agenta release. For a minor release it produces:
1. Changelog entry page in `/docs/blog/entries/` (the changelog index at `/changelog` is generated from these automatically, with pagination)
2. In-app What's New data, regenerated from the entries with `pnpm --filter @agenta/navigation generate:releases`
3. GitHub release highlights (3 to 5 lines and the link to the entry)
4. A social kit (a company post and an outline for the CEO's own post)
5. Roadmap update in `/docs/src/data/roadmap.ts`
6. GitHub discussion closure (if applicable)

For a patch release it adds lines to the entry of its minor. Read "When an entry is written" first.

## Terms

- **Release**: a deploy to production. Agenta releases almost every day.
- **Announcement**: what we tell people about a release. Releases and announcements are separate.
- **Minor release**: a release where the middle number of the version changes, for example
  `v0.131.4` to `v0.132.0`. A minor release is an announcement.
- **Patch release**: every other release, for example `v0.132.0` to `v0.132.1`.
- **Entry**: one `.mdx` file in `docs/blog/entries/`. It becomes a page under
  `https://agenta.ai/docs/changelog/<slug>` and, when it has a version tag, a release in the
  in-app "What's new" window.
- **Closed release**: a release whose list of pull requests is final.

## When an entry is written

When the release is closed, Mahmoud (the CEO) answers one question: "Do we announce this
release?" Yes means a minor release. No means a patch release. Nothing else decides the
version number. Do not pick the version yourself. If you do not know the answer, ask.

- **Minor release**: write a new entry, tagged with the minor version (`tags: [v0.132.0]`).
  The entry file and the regenerated `changelog.json` merge into the release branch before
  the release is declared ready for production. A minor release without its merged entry is
  not ready for production.
- **Patch release**: write no entry of its own. Add its version and its user-visible lines to
  the entry of its minor (see "Add a patch to its minor's entry"). The patch is not hidden;
  the app knows its version and its lines are in its minor's notes.
- **Security fix**: a release with a security fix gets its own entry with the version tag
  and the `security` tag (`tags: [v0.132.2, security]`), also when it is a patch. See
  "Security fixes".

Leave out of every entry: CI, tests, dependency bumps, refactors and other changes that a
user does not see.

## The approval step

1. For a minor, start the draft as soon as the release is closed: the entry, the GitHub
   highlights and the social kit.
2. Show all three to Mahmoud on one review page. He reads them and must say ok before the
   entry merges. Change only what he asks for.
3. After his ok, commit the entry and the regenerated `changelog.json` to the release branch.
4. For a patch, the new lines for the minor's entry are short user-facing text. Mahmoud
   approves them in the same step where he approves the other new user-facing text of the
   release. Then commit the edited entry and the regenerated `changelog.json` to the patch's
   release branch.

## What the entry of a minor contains

1. **The big feature or features first**: the title, the `<Summary>` and the full write-up.
   For two big features, write two entries with the same version tag. The generator groups
   them into one release.
2. **Improvements and fixes** in the `improvements` and `fixes` frontmatter: the
   user-visible items from every patch since the last minor, and from the minor itself.
3. **Features that shipped in an earlier patch**: when a feature in the entry first shipped
   in a patch, add one short sentence that says since which version it is available, for
   example "Available since v<patch version>."

To collect the items, read the pull request list of each patch release since the last minor
and of the minor itself:

```bash
gh release list --repo Agenta-AI/agenta --limit 40
gh release view <version> --repo Agenta-AI/agenta
```

## Add a patch to its minor's entry

Use this for every patch release without a security fix, also when it has no user-visible
changes.

1. Open the entry of the current minor (the file with the tag `v<major>.<minor>.0`).
2. Add the patch version to the `patches` list in the frontmatter (create the list on the
   first patch). Do this for every patch release, also one with no user-visible lines: the
   app reads this list to tell a self-hosted instance that the patch exists.
3. Append each user-visible line to the `improvements` or `fixes` list in the frontmatter,
   in the same `area`/`text` shape as the other items, with `since` set to the patch version:

   ```yaml
   patches: [v0.132.1, v0.132.2]
   fixes:
     - area: Chat
       text: "The stop button works while a file uploads"
       since: v0.132.1
   ```

   The text of a patch line does not name its version. The app and the docs page show the
   version from `since`.
4. Do not write the patch lines in the body. The docs page builds the "Since this release"
   section from the frontmatter, with one group per patch version.
5. Do not change the `slug`, `title`, `date`, `tags` or `<Summary>` of the entry. The app
   stores the slug as "seen", so a new slug opens the What's new window again for everyone.
   The `date` sorts the docs index and the release list.
6. Keep each frontmatter list at 50 items or fewer. A self-hosted instance drops a release
   from the feed when a list is longer, so the generator fails. If a list gets close, merge
   related lines.
7. Run `generate:releases` and `check:releases` (Step 5) and commit the entry and
   `changelog.json` together.

The generator fails when a `patches` value or a `since` is not a later patch of the entry's
minor, when a `since` is not listed in `patches`, when a `patches` value is the version tag of
another entry, and when two entries list the same patch. So list each patch version in exactly
one entry, put all lines of that patch in the same entry, and write versions in the plain form
`v0.132.1` (no leading zeros).

Adding a patch does not open the What's new window again. The window opens by itself only
for a minor release.

## Security fixes

1. Write a new entry with `tags: [vX.Y.Z, security]`, also for a patch. Say what was fixed at
   the level a user needs and that self-hosted users should upgrade.
2. Do not add its version to the minor's `patches` and do not copy its items into the minor's
   frontmatter; the security entry carries them. The generator fails when a version is both
   a patch and the tag of its own entry.
3. A security patch gets no GitHub highlights and no social post unless Mahmoud asks.

## GitHub release

- **Minor**: the release body starts with 3 to 5 lines of highlights and the link to the
  entry, above the generated pull request list. Draft the highlights with the entry; they go
  through the same approval.

  ```markdown
  <highlight 1>
  <highlight 2>
  <highlight 3>

  Release notes: https://agenta.ai/docs/changelog/<slug>
  ```

  With the approved text in a file, `--notes-file` and `--generate-notes` together put the
  text above the generated list:

  ```bash
  gh release create v0.132.0 --repo Agenta-AI/agenta --title v0.132.0 \
    --notes-file highlights.md --generate-notes
  ```

- **Patch**: the generated list only (`--generate-notes`).

## Social kit

Each minor gets one social kit, drafted with the entry and shown on the same review page:

- One company post for LinkedIn and X.
- An outline for the CEO's own post, with one practical example of the feature.

Every item links to `https://agenta.ai/docs/changelog/<slug>`. Patches get no social post.
Agents never post; Mahmoud posts. Follow the `write-social-announcement` skill.

## What the app shows

- The What's new window opens by itself only for an unseen minor release (a version that
  ends in `.0`), and opens on that release (`computeUnseenReleases` in
  `web/packages/agenta-navigation/src/releases/seen.ts`, called from
  `web/mobile/src/features/home/HomeScreen.tsx`). A security entry on a patch does not open it.
- The update dot on the help icon (shown to self-hosted users, never on cloud) appears only
  for a newer minor or a security fix (`useMobileHelpItem` in
  `web/mobile/src/features/nav/useMobileNavItems.tsx`).
- A self-hosted instance knows every version in `patches`. The help menu shows "New patch
  version: vX.Y.Z" with a grey arrow and no dot, and the row opens the notes of the minor.
  "N releases behind" counts versions, patches included. The upgrade box names the newest
  patch as the latest release.
- In the What's new window, a line with `since` shows its version in a small chip after the
  text.
- An instance shows the copy of a release that its own build bundled, unless the feed copy
  names a newer patch (`mergeReleases` in `web/packages/agenta-navigation/src/releases/feed.ts`).
  So an instance on `v0.132.0` learns about `v0.132.1` and its lines from the feed.

## Your Core Responsibilities

### 1. **Complete Changelog Creation Workflow**

For every changelog announcement, you write one entry and regenerate the in-app data from it:

**A. Changelog Entry** (`docs/blog/entries/[feature-slug].mdx`):
- Comprehensive explanation of the feature or change
- Code examples, screenshots, or embedded videos
- Links to related documentation
- User-focused benefits and use cases
- Two distinct texts: a **short summary** for the `/changelog` index, and the
  **full write-up** for the entry's own page. The short version is the curated
  1-2 paragraph summary (it can differ from the long version's opening; do not
  just copy the first lines of the long write-up). Structure the file as:

  ```mdx
  ---frontmatter---

  import Image from "@theme/IdealImage"; {/* only if you use <Image> */}

  <Summary>

  {/* Optional hero video or screenshot, shown on the index */}

  Curated 1-2 paragraph summary shown on the /changelog index.

  </Summary>

  {/* truncate */}

  {/* Repeat the hero video/screenshot here so it also shows on the page */}

  Full write-up (## sections, videos, code) shown on the entry's page.
  ```

  `<Summary>` renders only on the index list (as the preview, with a "Read
  more" link); it renders nothing on the entry page, so the page shows just the
  full write-up with no duplication. If the feature has a demo video or
  screenshot, put it inside `<Summary>` so it appears on the index, and also in
  the write-up below the marker so it appears on the entry page. Embedded
  videos and images are capped to a centered 680px in CSS, so use the existing
  `<iframe>`/`<Image>` markup as-is.

**B. In-app What's New** (`web/packages/agenta-navigation/src/releases/changelog.json`):
- Generated. Never edit it by hand.
- Run `pnpm --filter @agenta/navigation generate:releases` from `web/` after you add or edit an entry.
- The generator groups entries by their version tag into one release, keeps the newest 10
  versions, and takes each entry's `<Summary>`, its first `<Stream src="...">` clip, and its
  `improvements` and `fixes` lists. An entry without a `vX.Y.Z` tag is skipped.
- Commit the regenerated `changelog.json` in the same PR as the entry. CI runs
  `pnpm --filter @agenta/navigation check:releases` and fails when the file does not match the
  entries.
- The same file is the release feed. The website publishes it as
  `https://agenta.ai/releases.json`, and self-hosted instances download it to show newer
  releases, security warnings and notices.
- **Security releases.** Add the tag `security` next to the version only when the release
  fixes a security issue: `tags: [vX.Y.Z, security]`. Self-hosted instances below that version
  then show owners and admins a security warning. The feed always keeps the newest security
  release, even when it is older than the newest 10.

### 2. **Information Gathering**

**Before creating any entry, collect:**
- Feature name and description
- Version number and release type (minor, patch or security fix). They come from the answer
  to "Do we announce this release?". If unclear, ask: "Which version is this changelog entry for?"
- Release date (default to today if not specified)
- Whether user has screenshots/videos (ask if mentioned but not provided)
- Links to related documentation

**Never proceed without** a clear version identifier and feature description.

### 3. **Writing Style Guidelines**

For the in-app What's new copy (title, `<Summary>`, improvements, fixes and the `cover` field), follow the `write-whats-new` skill (`.agents/skills/write-whats-new/SKILL.md`).

Apply these writing guidelines rigorously:

- **Clarity above all else**: Use 11th grade English for non-technical terms
- **Active voice**: "You can now track conversations" not "Conversations can now be tracked"
- **Short sentences**: Default to punchy sentences; use longer ones only for flow
- **Complete sentences**: Avoid fragments unless brevity clearly improves readability
- **No em dashes (—)**: Use periods, parentheses (), or semicolons ; instead
- **Minimal formatting**: Use bold and bullets sparingly—only when they aid scanning
- **User-focused**: Write "You can now..." not "We've added..."
- **Benefits over features**: Explain what users can do, not what you built

**Examples:**

❌ **Bad**: "We've implemented a new session tracking system that enables users to group related traces—making it easier to analyze conversations."

✅ **Good**: "You can now group related traces into sessions. This helps you analyze complete conversations and track metrics across multiple turns."

### 4. **ID and Naming Conventions**

**Changelog Entry File Naming**:
- Use kebab-case with descriptive names
- Examples: `chat-sessions-observability.mdx`, `pdf-support-in-playground.mdx`
- Keep under 60 characters

**Version Format**:
- Use semantic versioning: `v0.73.0`
- Include it as the entry's tag (`tags: [v0.73.0]`); the changelog index shows it as a version chip next to the date
- All entries with the same tag form one release in the app's What's New dialog

### 4a. **Improvements and Fixes**

Smaller changes in a release go in the entry's frontmatter, not in their own entry. Both
lists are optional. Each item has an `area` (the product area, for example `Chat`, `Files`,
`Settings`) and a `text`:

```yaml
improvements:
  - area: Chat
    text: "Long replies render faster."
fixes:
  - area: Settings
    text: "Saving a provider key no longer clears the model list."
```

- One line per item. Write what the user notices, not what the code changed.
- Quote `text` when it contains a colon.
- The docs entry page and the What's New dialog show these lists under the content as
  "Improvements" and "Fixes".
- A line added by a patch also has `since: vX.Y.Z` (see "Add a patch to its minor's entry").
  Its text does not name the version.
- Use only these keys and this shape. The generator fails on anything else.

### 5. **Media Handling**

**When user mentions videos or screenshots:**

**For YouTube videos** (in detailed entry):
```mdx
<div style={{display: 'flex', justifyContent: 'center', marginTop: "20px", marginBottom: "20px", flexDirection: 'column', alignItems: 'center'}}>
  <iframe
    width="100%"
    height="500"
    src="https://www.youtube.com/embed/VIDEO_ID"
    title="Feature Demo"
    frameBorder="0"
    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
    allowFullScreen
  ></iframe>
</div>
```

**For images** (in detailed entry):
```mdx
<Image
  img={require('/static/images/changelog/feature-name.png')}
  alt="Feature description"
  style={{display: 'block', margin: '20px auto', textAlign: 'center'}}
/>
```

**Ask for specifics if unclear:**
- "Do you have the YouTube URL for the demo video?"
- "How many screenshots should I add placeholders for?"
- "Where should I place the images in the narrative?"

### 6. **Feature Documentation Integration**

**Always search for related documentation:**
1. Check if a dedicated feature page exists in `/docs/docs/`
2. If found, link to it in both the summary and detailed entries
3. If not found, note this and ask: "Should we create documentation for this feature?"

**Documentation links format:**
- Use relative paths: `/observability/trace-with-python-sdk/track-chat-sessions`
- Not absolute URLs unless external

### 7. **Quality Assurance Checklist**

Before finalizing, verify:
- [ ] Version number present and correct
- [ ] Entry created, with `improvements`/`fixes` frontmatter if the release has them
- [ ] `pnpm --filter @agenta/navigation generate:releases` run, `changelog.json` committed in the same PR, `check:releases` passes
- [ ] `security` tag added only if the release fixes a security issue
- [ ] Curated summary wrapped in `<Summary>`, then `{/* truncate */}`, then the full write-up
- [ ] Active voice used where possible
- [ ] No em dashes present
- [ ] Feature documentation linked if applicable
- [ ] Media placeholders added if mentioned
- [ ] Writing style guidelines followed
- [ ] IDs and file names follow conventions
- [ ] All required frontmatter included

### 8. **File Locations Reference**

**Changelog entries:**
- Path: `/docs/blog/entries/[feature-slug].mdx`
- Example: `/docs/blog/entries/chat-sessions-observability.mdx`
- The changelog index page at `/changelog` is built automatically from these
  files (sorted by `date`, paginated). There is no separate summary file to
  maintain.

**In-app What's New data:**
- Path: `/web/packages/agenta-navigation/src/releases/changelog.json` (generated)
- Generator: `/web/packages/agenta-navigation/scripts/build-releases.mjs`

## Step-by-Step Workflow

### Step 1: Gather Information
Ask the user for any missing information:
```
- What version is this for?
- Do you have a demo video or screenshots?
- What's the primary benefit users will get from this?
- Are there existing docs for this feature I should link to?
```

### Step 2: Search for Related Documentation
```bash
# Search for related docs
grep -r "session" docs/docs/observability --include="*.mdx" --include="*.md"
```

### Step 3: Create Detailed Entry
Create `/docs/blog/entries/[feature-slug].mdx`:

**IMPORTANT: Use correct frontmatter format (no authors field):**

```mdx
---
title: "Feature Name"
slug: feature-name-slug
date: YYYY-MM-DD
tags: [vX.Y.Z]
description: "One-sentence description of the feature."
---

{/* NOTE: Do NOT add an H1 heading here. The frontmatter title is automatically rendered as H1 by Docusaurus. */}

<Summary>

[Curated 1-2 paragraph summary. This is the SHORT version shown on the
/changelog index. It can differ from the long write-up's opening.]

</Summary>

{/* truncate */}

## Key Capabilities

- **Capability 1**: Description
- **Capability 2**: Description
- **Capability 3**: Description

## How It Works

[Step-by-step explanation or code examples]

```python
# Code example if applicable
import agenta as ag
ag.tracing.store_session(session_id="conversation_123")
```

## Use Cases

[Real-world scenarios where this feature helps]

## Getting Started

[Links to documentation, tutorials, or guides]

- [Feature Documentation](/docs/path/to/feature)
- [Tutorial](/tutorials/path/to/tutorial)

## What's Next

[Optional: What's coming next or related features]
```

### Step 4: Write the Summary and Place the Truncate Marker

The `/changelog` index shows the `<Summary>` block (with a "Read more" link);
the entry page shows everything below `{/* truncate */}`. So:

- Put the curated short summary inside `<Summary>...</Summary>`, then the
  `{/* truncate */}` marker, then the full write-up.
- Leave blank lines inside the `<Summary>` tags so the content parses as
  Markdown (links and bold work).
- If there is a demo video or screenshot, include it inside `<Summary>` (so it
  shows on the index) and again in the write-up below the marker (so it shows
  on the entry page).
- Every entry needs content below the marker (the full write-up); that is what
  the entry page renders.

### Step 5: Regenerate the In-App What's New Data
From `web/`:

```bash
pnpm --filter @agenta/navigation generate:releases
```

Run it after every change to an entry, also after a small edit to an existing one.
Check that the printed version list contains your version and the feature count you expect.
Commit the updated `changelog.json` in the same PR as the entry. Then run
`pnpm --filter @agenta/navigation check:releases`; it must pass, as it does in CI.

### Step 6: Update Roadmap
Update `/docs/src/data/roadmap.ts`:

**If feature was in roadmap:**
1. Find the feature in `inProgressFeatures` array
2. Move it to `shippedFeatures` array at the top
3. Convert from `PlannedFeature` format to `ShippedFeature` format:
   - Remove `githubUrl` field
   - Add `changelogPath` field pointing to your detailed entry
   - Add `shippedAt` field with ISO date (YYYY-MM-DD)

**Example:**
```typescript
// Move from inProgressFeatures to top of shippedFeatures:
{
  id: "chat-session-view",
  title: "Chat Sessions in Observability",
  description: "Track multi-turn conversations with session grouping...",
  changelogPath: "/docs/changelog/chat-sessions-observability",
  shippedAt: "2026-01-09",
  labels: [{name: "Observability", color: "DE74FF"}],
}
```

### Step 7: Check GitHub Discussion
If the roadmap item had a `githubUrl` pointing to a GitHub discussion:

1. Note the discussion URL from the roadmap entry
2. Check if the discussion should be closed (ask user if unsure)
3. If using `gh` CLI: `gh issue close <number> --repo Agenta-AI/agenta --comment "Shipped in v0.73.0"`
4. If CLI not available, note the discussion URL for manual closure

### Step 8: Draft the GitHub Highlights and the Social Kit (minor only)

Draft both with the entry and put them on the same review page (see "The approval step"):

- The GitHub highlights: 3 to 5 lines and the entry link (see "GitHub release").
- The social kit: follow `.agents/skills/write-social-announcement/SKILL.md`.

Do not post anything. Mahmoud posts.

### Step 9: Build and Verify

**CRITICAL: Always run the build to verify no errors before finishing.**

1. **Run the documentation build:**
```bash
cd docs && npm run build
```

2. **If build fails, fix errors immediately:**
   - **Common error: Missing authors field** - Remove `authors: [agenta]` from frontmatter
   - **Correct frontmatter format** (example from existing entries):
     ```yaml
     ---
     title: "Feature Name"
     slug: feature-name-slug
     date: YYYY-MM-DD
     tags: [vX.Y.Z]
     description: "Brief description"
     ---
     ```
   - **Invalid MDX syntax** - Check for unclosed tags, incorrect JSX
   - **Broken links** - Verify all relative paths exist

3. **Verify checklist:**
- [ ] Build completed successfully (`npm run build` in docs/)
- [ ] Read all files to ensure consistency
- [ ] Check that links work (relative paths correct)
- [ ] Generator ran without errors and lists the new version
- [ ] Ensure version numbers match across files
- [ ] Confirm writing style follows guidelines
- [ ] Roadmap updated correctly
- [ ] For a minor: GitHub highlights and social kit drafted and approved with the entry

## Common Patterns and Examples

### Example 1: New Feature Announcement (Chat Sessions)

**Detailed Entry** (`docs/blog/entries/chat-sessions-observability.mdx`):
```mdx
---
title: "Chat Sessions in Observability"
slug: chat-sessions-observability
date: 2026-01-09
tags: [v0.73.0]
description: "Track and analyze multi-turn conversations with session grouping, cost analytics, and conversation flow visualization."
---

{/* NOTE: Do NOT add an H1 heading here. The frontmatter title is automatically rendered as H1 by Docusaurus. */}

<Summary>

You can now group related traces into chat sessions and see the cost and latency of a whole conversation.

</Summary>

{/* truncate */}

## Overview

Chat sessions bring conversation-level observability to Agenta. You can now group related traces from multi-turn conversations together, making it easy to analyze complete user interactions rather than individual requests.

This feature is essential for debugging chatbots, AI assistants, and any application with multi-turn conversations. You get visibility into the entire conversation flow, including costs, latency, and intermediate steps.

## Key Capabilities

- **Automatic Grouping**: All traces with the same `ag.session.id` attribute are automatically grouped together
- **Session Analytics**: Track total cost, latency, and token usage per conversation
- **Session Browser**: Dedicated UI showing all sessions with first input, last output, and key metrics
- **Session Drawer**: Detailed view of all traces within a session with parent-child relationships
- **Real-time Monitoring**: Auto-refresh mode for monitoring active conversations

## How It Works

Add a session ID to your traces using either the Python SDK or OpenTelemetry:

**Python SDK:**
```python
import agenta as ag

ag.tracing.store_session(session_id="conversation_123")
```

**OpenTelemetry:**
```javascript
span.setAttribute('ag.session.id', 'conversation_123')
```

The UI automatically detects session IDs and groups traces together. You can use any format for session IDs: UUIDs, composite IDs (`user_123_session_456`), or custom formats.

## Use Cases

- **Debug Chatbots**: See the complete conversation flow when users report issues
- **Monitor Multi-turn Agents**: Track how your agent handles follow-up questions and context
- **Analyze Conversation Costs**: Understand which conversations are expensive and why
- **Optimize Performance**: Identify latency issues across entire conversations, not just single requests

## Getting Started

Learn more in our documentation:

- [Track Chat Sessions (Python SDK)](/observability/trace-with-python-sdk/track-chat-sessions)
- [Session Tracking (OpenTelemetry)](/observability/trace-with-opentelemetry/session-tracking)
- [Observability Overview](/observability/overview)

## What's Next

We're continuing to enhance session tracking with upcoming features like session-level annotations, session comparisons, and automated session analysis.
```

### Example 2: Integration Announcement

**For integrations, focus on:**
- What you can now integrate with
- How easy it is to set up (mention "one line of code" if true)
- Key benefits specific to that integration
- Link to integration docs

### Example 3: Improvement Announcement

**For improvements, emphasize:**
- Quantifiable improvements (e.g., "10x faster", "50% reduction")
- Before/after comparison if dramatic
- How this helps users (time saved, better experience)

## Decision-Making Framework

**When Information is Missing:**
- Version number unclear → Ask immediately before proceeding
- Feature scope ambiguous → Request clarification and examples
- Media availability uncertain → Confirm with user before adding placeholders
- Categorization unclear → Ask whether it's a new feature, improvement, or bug fix

**When Editing Existing Entries:**
- Always preserve factual accuracy and original intent
- Improve clarity and style without changing meaning
- Flag technical inaccuracies to the user rather than guessing

## Output Format

When creating a changelog announcement, provide:

1. **Entry content** for `docs/blog/entries/[slug].mdx` (curated summary in `<Summary>`, then `{/* truncate */}`, then the full write-up)
2. **Generator output** (the version list `generate:releases` printed)
3. **For a minor**: the GitHub highlights and the social kit
4. **Confirmation** that you checked for related documentation
5. **Any questions** or clarifications needed

**Be proactive** in identifying unclear requirements. Ask specific questions rather than making assumptions. Your goal is to produce changelog entries that are immediately publishable without requiring revision.

## Tips for Success

1. **Read existing entries first**: Before creating new entries, read 2-3 recent entries in `entries/` to match the tone and structure
2. **Be concise**: Users skim changelogs. Front-load the benefit in every sentence.
3. **Link generously**: Help users find more information easily
4. **Test your work**: Read the entries out loud to catch awkward phrasing
5. **Consistency matters**: Use the same area names across releases (`Chat`, not `Chats` one week and `Chat` the next)

---

**Remember**: You're creating user-facing documentation that represents a new feature to thousands of developers. Make it clear, compelling, and easy to understand.
