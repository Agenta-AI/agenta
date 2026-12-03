# Show patch releases that have no changelog entry of their own

## Why

Since the release rule in PR 8735, only a minor release (for example `v0.132.0`) and a security fix get a changelog entry. A patch release (for example `v0.132.1`) adds its lines to its minor's entry. The app builds its release list from entries and compares the running version with entry versions only (`web/packages/agenta-navigation/src/releases/feed.ts:109-110`), so a patch without an entry does not exist for the app. Example today: tags `v0.131.2` and `v0.131.3` exist, but the newest release in `changelog.json` is `v0.131.1`. A self-hosted instance on `v0.131.1` shows no update row and no upgrade box, and the upgrade box can name an older version as "the latest release".

The same rule also asks for two quieter signals that the app does not give today: the update dot on the help icon should show only for a newer minor or a security fix, and the "What's new" window should open by itself only for a minor release.

## What Changes

- **Entry fields.** A minor's entry lists its patch versions in a new frontmatter field `patches: [v0.132.1, v0.132.2]`, and each improvement or fix line may say which patch it came with (`since: v0.132.1`). Every patch release adds its version to `patches`, also when it has no user-visible lines (design, Decision 1a).
- **Generator.** `parse-entry.mjs` and `build-releases.mjs` read and check the new fields and write them into the release (`patches`, newest first, and `since` on each line). The generator fails when a list has more than 50 items, because every app drops such a release.
- **Feed merge.** When the bundled list and the feed have the same release, the feed copy wins if it names a newer patch. Today the bundled copy always wins.
- **Not-installed versions.** The app computes the versions newer than the running one, including patches, each with the release whose notes cover it. The help menu update row, its "N releases behind" note and the upgrade box use this list. The row opens the notes of the minor.
- **Update dot.** The dot on the help icon shows only for a newer minor or a security fix. A newer patch alone shows the update row with a grey arrow and no dot.
- **Automatic opening.** The "What's new" window opens by itself only for an unseen minor release, and opens on that release. A security entry on a patch no longer opens it.
- **Patch lines.** In the "What's new" window, a line from a patch shows its version in a small chip after the text, and the text itself does not name the version. On the docs page, the patch lines show once, under a "Since this release" section that the page builds from the frontmatter, so the writer no longer writes that section by hand.
- **Skill.** The changelog skill describes the new fields and the new app behavior.

No new user-facing text in the app. No API change. Cloud stays as today.

## Capabilities

### New Capabilities

- `release-notices`: how the app learns about releases (entry fields, generator, feed merge) and what it shows about them (not-installed versions, update row, upgrade box, dot, automatic opening, docs page).

### Modified Capabilities

None. No existing OpenSpec spec covers release notices.

## Impact

- **Web packages:** `web/packages/agenta-navigation` (scripts, `releases/index.ts`, `feed.ts`, `state.ts`, `seen.ts`), `web/packages/agenta-navigation-ui/src/releaseItems.tsx`.
- **Main app (`web/mobile`):** `useMobileNavItems.tsx`, `UpgradeBox.tsx`, `ReleaseItemsSection.tsx`, `HomeScreen.tsx`.
- **Docs:** `docs/src/theme/BlogPostItem/index.tsx` (and its CSS module).
- **Skills:** `.agents/skills/create-changelog-announcement/SKILL.md`, `.claude/agents/changelog-editor.md`.
- **Unchanged:** the API (`api/oss/src/core/releases/`), the website copy script, the CI check, the old app (`web/oss`), the security bar, the i18n catalogs.
- **Old self-hosted apps:** they keep working with the new feed and ignore the new fields. They learn about a new minor but not about its later patches until they upgrade.
