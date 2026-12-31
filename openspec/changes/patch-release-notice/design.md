# Design: show patch releases that have no changelog entry of their own

## Context

### How the release list travels today

```
docs/blog/entries/*.mdx  (frontmatter + body, written by hand)
  -> parse-entry.mjs, build-releases.mjs     (pnpm --filter @agenta/navigation generate:releases)
  -> web/packages/agenta-navigation/src/releases/changelog.json   (committed, bundled in the web image)
  -> web/website/scripts/copy-releases.mjs   (publishes https://agenta.ai/releases.json on a push to main)
  -> API GET /instance/releases               (downloads the feed, caches it 12 hours, adds the running version)
  -> the app: merge bundled list + feed, compare with the running version
```

In backend terms, `changelog.json` is a build-time fixture baked into the frontend image, and the feed is the same file served from the website. The API is a caching pass-through: it keeps each release as a plain dict and never reads its fields (`api/oss/src/core/releases/service.py:26-36`, `dtos.py:6-10`).

### Today's behavior, with evidence

| Behavior | Evidence |
| --- | --- |
| One release per version tag found on an entry; a version without an entry makes no release | `build-releases.mjs:27-50`, `parse-entry.mjs:111-112` |
| An item keeps only `area` and `text` | `parse-entry.mjs:54-62` |
| The frontmatter parser accepts scalars, inline lists and lists of flat maps, and throws on anything deeper | `parse-entry.mjs:26-52` |
| "Newer" compares release ids only | `feed.ts:109-110` |
| The bundled copy of a release wins over the feed copy | `feed.ts:93-106` |
| The feed validation checks known fields only and passes unknown fields through; it drops a release with no features or a list over 50 items | `feed.ts:45-87` |
| The update row and its target come from `notInstalled[0]` | `releaseItems.tsx:120`, `137-156`; `useMobileNavItems.tsx:483-496` |
| The help icon dot shows for any update size, grey for patches | `useMobileNavItems.tsx:447-461`; `releaseItems.tsx:59-63` |
| The upgrade box names `notInstalled[0].id` as the latest and counts releases | `UpgradeBox.tsx:57-58`, `84-91` |
| Railway commands pin image tags to that version | `upgradeCommands.ts:37-41` |
| The window opens by itself for any unseen entry slug in the bundled list, on the first rail row | `seen.ts:10-22`, `56-63`; `HomeScreen.tsx:62-73`; `WhatsNewDialog.tsx:60-62` |
| Cloud and instances without the feed get no upgrade signals | `state.ts:67-86` |
| The old app passes no `notInstalled`, so it never shows an update row | `web/oss/src/components/Sidebar/scopes/bottomSection.tsx:171-181` |
| The docs page renders all frontmatter items in one block after the body | `docs/src/theme/BlogPostItem/index.tsx:68-87` |

Under the rule in PR 8735 (`.agents/skills/create-changelog-announcement/SKILL.md`, "What the app shows"), patches have no entries. So:

- a newer patch is invisible: no update row, no upgrade box, and the box may name an older version as the latest;
- a security entry on a patch is a new slug, so it opens the "What's new" window for every user;
- each patch line is written twice (frontmatter and the body section "Since this release") and shows twice on the docs page.

## Goals / Non-Goals

**Goals**

1. A self-hosted instance knows every patch of a minor it can see in the list. The help menu shows "New patch version: vX.Y.Z", the upgrade box names that version as the latest, and the row opens the minor's notes.
2. The help icon dot shows only for a newer minor or a security fix.
3. The "What's new" window opens by itself only for a minor release.
4. Cloud stays as today.
5. The docs page shows each patch line once.

**Non-Goals**

- Teaching old self-hosted apps (already deployed) about patches. They keep working and see the next minor.
- Extra upgrade steps for a single patch (`upgrade_notes` stays per entry). A version-bounded notice in `notices.json` (`minVersion`, `maxVersion`) already covers a rare patch that needs a warning.
- Backfilling `patches` on the entries of `v0.131.x`. Only apps that ship with this change read the field, and they run a version at or above the patches of `v0.131`.
- Changes to the API, the website copy script, the CI check, the security bar, the old app, or the i18n catalogs.

## Decisions

### Decision 1: how the list learns that a patch exists

| Option | Who writes the data | Patch with no lines | Old apps reading the new feed | Size of change |
| --- | --- | --- | --- | --- |
| **A. Frontmatter on the minor's entry: `patches: [v0.132.1, ...]` and `since: v0.132.1` on each patch line** | **The release step that already edits the minor's entry** | **Listed in `patches`, so the app knows it (Decision 1a)** | **Ignore both fields; keep the release** | **Small: two fields, parsed by the existing frontmatter parser** |
| B. Parse the "### vX.Y.Z" headings and bullets of the body section "Since this release" | Same writer; the body becomes data | Needs an empty heading in public docs | Same as A | Medium: a Markdown parser for bullets, fragile against prose edits; security link lines do not fit the item shape |
| C. Take the newest version from the repo version (`sdks/python/pyproject.toml`) at generate time | Nobody; automatic | Known | Same as A | Small code, but `changelog.json` goes stale at each version bump, and `--check` only runs on docs PRs (`18-docs-preview.yml:124-125`), so drift is not caught. Gives no per-line version |
| D. Emit one release object per patch in the feed | Generator | Possible | Old apps drop it when it has no features (`feed.ts:51-52`), or show duplicate rows when it copies the minor's feature; more objects push the appended security fix toward the 50-release cut (`feed.ts:23`, `build-releases.mjs:55-56`) | Medium: every reader must learn to hide or group patch objects |

Option A keeps one place for the data (the frontmatter that the app already reads), fits the parser as it is (`patches` is an inline list like `tags`; `since` is one more key in a flat item map, `parse-entry.mjs:44-48`), and changes nothing for old apps.

Field roles (from the `design-interfaces` skill):

| Field | Where | What it is | Role | Owner | Changes when |
| --- | --- | --- | --- | --- | --- |
| `patches` | entry frontmatter; generated `Release.patches` | The patch versions whose lines are folded into this release. A patch with its own entry (a security fix) is its own release and is not listed | data | release process | once per patch release |
| `since` | each item in `improvements` and `fixes`; generated `ReleaseItem.since` | The version a line first shipped in | data | release process | when the line is added |

`patches` lives on the release because it describes the release. The `Release` doc comment in `index.ts` changes from "Every docs changelog entry that shares one version tag" to "The notes of one version tag and of the patch versions in `patches`", and `patches` gets the meaning above as its doc comment. `since` lives on the item because it describes that line. No field is config or policy. The names follow the existing camelCase JSON and the skill's own wording ("Available since v...").

Example entry (minor with two patches; the second has no user-visible lines and is still listed, see Decision 1a):

```yaml
---
title: "..."
slug: v0-132-0-...
date: 2026-12-01
tags: [v0.132.0]
patches: [v0.132.1, v0.132.2]
improvements:
  - area: Chat
    text: "Long answers keep their place when you scroll"
  - area: Settings
    text: "Members list shows the last sign-in"
    since: v0.132.1
fixes:
  - area: Chat
    text: "The stop button works while a file uploads"
    since: v0.132.1
---
```

Generated release (newest patch first):

```json
{
  "id": "v0.132.0",
  "date": "2026-12-01",
  "features": [{"id": "v0-132-0-...", "title": "...", "body": "...", "link": "..."}],
  "improvements": [
    {"area": "Chat", "text": "Long answers keep their place when you scroll"},
    {"area": "Settings", "text": "Members list shows the last sign-in", "since": "v0.132.1"}
  ],
  "fixes": [{"area": "Chat", "text": "The stop button works while a file uploads", "since": "v0.132.1"}],
  "patches": ["v0.132.2", "v0.132.1"]
}
```

Generator checks (the build fails, as it does today for a bad cover or link):

- each `patches` value is a version with the entry's major and minor and a higher patch number, written plainly (`v0.132.1`, no leading zeros, because the app compares the parts as text);
- each `since` is listed in the entry's `patches` (so it is a later patch of the entry's minor);
- no `patches` value is the version tag of another entry (a security fix has its own entry and is not listed);
- no patch is listed in the `patches` of more than one entry;
- after merging the entries of one version, `features`, `improvements`, `fixes` and `patches` each hold at most 50 items.

When two entries share a minor version, the generator joins their `patches` lists.

### Decision 1a: every patch release adds its version to `patches`

Decided: answer A. Every patch release adds its version to the `patches` field of its minor's entry, also when it has no user-visible lines. The generator writes `Release.patches` from that field, and checks that each `since` is listed in it.

| Option | A patch with no lines |
| --- | --- |
| **A. The version is always added to `patches`** | **The app names it as the latest version and counts it. The docs page shows no group for it.** |
| B. Only patches with lines are known (derive `patches` from `since`) | The app names the previous patch as the latest, and Railway commands pin that version. |

The changelog skill states the rule.


### Decision 2: the feed copy wins when it names a newer patch

| Option | Effect |
| --- | --- |
| Keep "bundled copy wins" | An app whose image bundled `v0.132.0` never sees patches added later. Goal 1 fails. |
| **Feed copy wins when its newest version (the highest of `id` and `patches`) is above the bundled copy's** | **The app sees new patches and their lines. The bundled copy still wins when the feed has nothing newer, so a stale feed or an older feed URL never replaces it.** |
| Feed copy always wins | Also works, but a feed that lags behind the image (a custom `AGENTA_RELEASE_FEED_URL`, or a cached feed) would replace newer bundled notes with older ones. |

When the feed copy replaces the bundled copy, it keeps `securityFix: true` if the bundled copy has it: a feed copy never removes a security flag that the build shipped. The feed copy goes through the same validation as any feed release (`isRelease`, `withSafeFields`). New validation in `withSafeFields`: `patches` is kept only if it is a list of at most 50 versions that each pass `isLaterPatch` (Decision 3); a `since` that is not a version is dropped from its line. A bad field never drops the release, as today for links and covers (`feed.ts:77-87`).

### Decision 3: one list of not-installed versions drives the update row and the upgrade box

Words: in code, a "release" is a notes object (`Release`, one version tag and the patches folded into it) and a "version" is one deployable tag. The UI word "release" in "N releases behind" and "N releases are not installed" counts versions, which matches the skill's definition ("Release: a deploy to production"). "Not installed" names both lists below; the suffix says the unit (`...Releases` or `...Versions`). The word "missing" is not used for either list, and the comments that use it today (`index.ts:20`, `feed.ts:119-123`, `state.ts:83`) change to "not installed".

Two helpers in `feed.ts` hold the version rules, so each rule has one owner in the app:

- `newestVersion(release)`: the highest of `id` and `patches`. Used by `mergeReleases` (Decision 2) and `newerVersions`.
- `isLaterPatch(version, release)`: same major and minor as `release.id`, higher patch number. Used by `withSafeFields` (Decision 2). The generator keeps its own copy, as it does today for the version pattern (`parse-entry.mjs:5`, `build-releases.mjs:13`, `feed.ts:3`), because the scripts do not import the TypeScript source.

New pure function in `feed.ts`, next to `newerReleases`:

```ts
/** A version above the running one, and the release whose notes cover it. */
export interface NewerVersion {
    version: string
    release: Release
}

/** Every version above `running` (release ids and their patches), newest first. Empty when the version is unknown. */
export const newerVersions = (releases: Release[], running: string | null): NewerVersion[]
```

New atom in `state.ts`, next to `notInstalledReleasesAtom`: `notInstalledVersionsAtom = newerVersions(releaseListAtom, upgradableVersionAtom)`. It is derived, not stored. It reads the same `upgradableVersionAtom` as today's readers, which is null on cloud and without the feed (`state.ts:67-71`), so cloud stays as today.

`newerVersions` returns each version once: a version that has its own entry is paired with that release, and a patch listed by two releases is paired with the first. `updateSize` takes the not-installed versions: "security" when one of them is the id of a release with `securityFix`; otherwise "patch" when the newest one has the running major and minor; otherwise "minor".

| Reader | Today | After |
| --- | --- | --- |
| Update row shows | `notInstalled[0]` exists | `notInstalledVersions[0]` exists |
| Row label version | `notInstalled[0].id` | `notInstalledVersions[0].version` |
| Row note count ("N releases behind") | releases with a newer id | not-installed versions |
| Row opens | `notInstalled[0]` | `notInstalledVersions[0].release` (the minor's notes for a patch) |
| Upgrade box latest, "releases behind" and "not installed" counts | `notInstalled[0].id`, releases | `notInstalledVersions[0].version`, versions |
| Upgrade box security count, extra steps | `notInstalled` | unchanged (a security release is one version, so the count unit is the same) |
| Rail and help menu "Not installed" tags | release id above running | unchanged |
| Security bar | `securityReleaseAtom` | unchanged |

`notInstalledReleasesAtom` stays for the tags, the security count and the extra steps. A tag marks a row of notes, and one row can cover several versions, so an instance on `v0.131.3` that knows `v0.132.0`, `v0.132.1` and `v0.132.2` sees "3 releases behind" and one row tagged "Not installed". Today it would say "1 release behind". A minor whose patch is not installed is not tagged: the instance runs that minor.

`buildReleaseNavItems` (`releaseItems.tsx`) gets an optional `notInstalledVersions?: NewerVersion[]` option. The update row uses its first item; `onOpenUpdate` receives that item's `release`. The old app passes neither option and keeps its current menu.

### Decision 4: the dot shows only for a newer minor or a security fix

| Option | Effect |
| --- | --- |
| Keep the grey dot for patches | Owners see a dot for every patch, which is almost daily. The rule asks for less noise. |
| **Dot only when the size is "minor" or "security"** | **The update row still shows for a patch, with its grey arrow, when the user opens the menu.** |

One condition in `useMobileNavItems.tsx:448`. The help icon's label "Update available" goes with the dot, as today.

### Decision 5: the window opens by itself only for a minor, on that minor

| Option | Effect |
| --- | --- |
| Any unseen slug (today) | A security entry on a patch opens the window for every user, also for members who cannot upgrade. |
| Unseen slugs of releases without `securityFix` | Also skips a minor that carries a security fix. |
| **Unseen slugs of minor releases only (patch number 0)** | **Matches the rule exactly. A security fix on a patch reaches owners and admins through the security bar, and everyone through the help menu.** |

`computeUnseenReleases` (`seen.ts:10-22`) keeps only releases whose id ends in `.0`. `HomeScreen.tsx:72` opens the window on the newest unseen minor (`openWhatsNew({releaseId: unseen[0].id})`) instead of the first rail row, which could be a newer security entry. Closing the window still marks every bundled slug as seen, so a security entry seen in the window stays seen.

Transition effect: entries written under the old rule on a patch version (for example `v0.131.1`) no longer open the window by themselves for users who have not seen them. Users who open the app after this ships most likely saw them already, or will see the next minor.

### Decision 6: the version of a patch line is shown beside it

In the "What's new" window, `ReleaseItemsSection.tsx` shows `since` in a small chip after the text of the line (for example "v0.132.1"), inside the text span: `<span class="ml-1.5 inline-flex rounded-sm bg-secondary px-1.5 whitespace-nowrap text-caption tabular-nums text-muted-foreground">`. The text of a patch line does not name its version, because the chip does; the changelog skill states this writing rule. The version is data, so there is no new translated text. The lines stay in the two existing folded sections, in frontmatter order. The "Latest" tag in the release rail stays as it is today.

### Decision 7: the docs page shows patch lines once

| Option | Effect |
| --- | --- |
| Keep the rule in PR 8735 (lines in the frontmatter and again in a hand-written body section) | Each patch line shows twice; two places to keep in sync. |
| **The page builds "Since this release" from the frontmatter** | **The block after the body shows the minor's own lines (no `since`) under "Improvements" and "Fixes", then a "Since this release" heading with one folded "vX.Y.Z" group per patch version that has lines, newest first. Each group uses the same folded style as "Improvements" and "Fixes", with a line count; inside a group, improvements come before fixes. The writer stops writing that body section.** |
| Version label on each line in one block | Simpler code, but a reader looking for "what changed in v0.132.1" has to scan the whole list. |

The heading "Since this release" is the text the skill already uses. The docs are English only, so there is no i18n work. A patch with no lines gets no sub-block. A security patch is not in `patches`; its own entry is next to the minor in the changelog list, so the minor no longer links to it from the body. The list page hint ("N improvements and M fixes in this release", `index.tsx:90-113`) keeps counting all lines.

### User-facing text

No new or changed strings in the app. These existing strings get new values or start to appear in new cases:

| Key (in all 7 locales under `web/packages/agenta-i18n/locales/*/`) | English text | Change |
| --- | --- | --- |
| `navigation.items.newPatchVersion` | "New patch version: {{version}}" | Now shows for a patch without an entry |
| `navigation.items.releasesBehind_one` / `_other` | "{{count}} release behind" / "{{count}} releases behind" | Counts versions, not entries |
| `navigation.items.updateAvailable` | "Update available" | No longer set for a patch alone (it goes with the dot) |
| `education.whatsNew.upgradeVersions` | "You run {{running}}. The latest release is {{latest}}." | `latest` can be a patch version |
| `education.whatsNew.releasesBehind_*`, `education.whatsNew.notInstalledCount_*` | "{{count}} releases behind", "{{count}} releases are not installed." | Count versions |
| `education.whatsNew.commandsNote`, `education.whatsNew.agentPrompt` | contain `{{latest}}` | `latest` can be a patch version |

Docs page (English only, not in i18n): the heading "Since this release" and the version sub-headings ("v0.132.1").

## Risks / Trade-offs

- **Old apps and patches.** Apps released before this change ignore `patches`. An instance on `v0.131.x` shows `v0.132.0` as the latest until it upgrades; Railway users copy commands for `v0.132.0`. After the upgrade, the new app names the newest patch. This comes from the new release rule, and no feed shape fixes it without showing duplicate rows to old apps (Decision 1, option D).
- **A patch with no lines is not in `patches`.** This happens when the writer forgets the step (Decision 1a). The app then names the previous patch as the latest. Nothing in CI can know a release happened.
- **Lists near 50 items.** A minor with many patches may pass 50 lines. The generator now fails instead of publishing a release that every app would drop. The writer merges related lines, as the skill already says.
- **Feed copy replaces bundled copy.** The feed copy is the same entry with lines added; the skill forbids changing the slug, title, date or summary. Its fields pass the same validation as any feed release.
- **Count meaning changes.** "3 releases behind" can now be one minor and two patches. This matches the skill's definition of a release.

## Migration

- No data migration and no API change.
- The generated `changelog.json` does not change until an entry uses the new fields: the generator writes `patches` and `since` only when present. `build-releases.mjs --check` passes on the current entries.
- First use: the first patch release after this change ships adds `patches` (and `since` on its lines) to its minor's entry.
- Rollback: revert the PR. Entries that already use the new fields still build with the old parser. It accepts any `key: value` line inside an item (`parse-entry.mjs:45-48`) and keeps only `area` and `text` (`parse-entry.mjs:60`). It accepts `patches` as an inline list and ignores it, because `parseEntry` reads only the keys it knows.
