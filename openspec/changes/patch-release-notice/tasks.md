## 1. Entry fields and generator

- [x] 1.1 `parse-entry.mjs`: read `patches` (inline list) and `since` on items; check that each patch is a later patch of the entry's minor and that each `since` is listed in the entry's `patches`; return `patches` on the parsed entry and `since` on items
- [x] 1.2 `build-releases.mjs`: join `patches` of entries with the same version (newest first, unique); fail when a patch is the version tag of another entry; fail when `features`, `improvements`, `fixes` or `patches` passes 50 items; write `patches` only when not empty
- [x] 1.3 Run `generate:releases` and confirm `changelog.json` does not change; run `check:releases`
- [x] 1.4 Tests in `tests/unit/releasesParseEntry.test.ts` for each check

## 2. App core (`@agenta/navigation`), after 1.1 for the types

- [x] 2.1 `index.ts`: add `Release.patches?: string[]`, `ReleaseItem.since?: string`, the `NewerVersion` type, and export the new function and atom; update the `Release` doc comment, the `patches` meaning, and the "missing" wording in the `UpdateSize` comment
- [x] 2.2 `feed.ts`: add `newestVersion` and `isLaterPatch`; `withSafeFields` keeps valid `patches` and `since` and drops bad ones; `mergeReleases` uses the feed copy when its `newestVersion` is higher; add `newerVersions`; `updateSize` takes the not-installed versions; change "missing" to "not installed" in the `updateSize` comment
- [x] 2.3 `state.ts`: add `notInstalledVersionsAtom` on `upgradableVersionAtom`; `updateSizeAtom` reads it; change "missing" in its comment
- [x] 2.4 `seen.ts`: `computeUnseenReleases` keeps only minor releases
- [x] 2.5 Tests in `releasesFeed.test.ts`, `releasesState.test.ts` (patch on a self-hosted instance, cloud, no feed) and `releasesSeen.test.ts`

## 3. App screens, after 2

- [x] 3.1 `agenta-navigation-ui/src/releaseItems.tsx`: optional `notInstalledVersions` option; the update row uses its first item and passes its release to `onOpenUpdate`
- [x] 3.2 `web/mobile/src/features/nav/useMobileNavItems.tsx`: label, count and target from `notInstalledVersionsAtom`; dot only for "minor" or "security"
- [x] 3.3 `web/mobile/src/features/education/UpgradeBox.tsx`: latest, "releases behind" and "not installed" counts from `notInstalledVersionsAtom`
- [x] 3.4 `web/mobile/src/features/education/ReleaseItemsSection.tsx`: show `since` in a small chip after the text of the line (design, Decision 6)
- [x] 3.5 `web/mobile/src/features/home/HomeScreen.tsx`: open on the newest unseen minor
- [x] 3.6 Tests in `web/mobile/tests/unit/upgradeNotices.render.test.tsx`: patch row without dot, row opens the minor, box names the patch, security dot, count of versions, auto-open on a minor only (the auto-open on a minor is covered by `releasesSeen.test.ts`; HomeScreen has no render test)

## 4. Docs and skill (parallel with 2 and 3)

- [x] 4.1 `docs/src/theme/BlogPostItem/index.tsx`: the block shows lines without `since`, then "Since this release" with one folded group per patch version that has lines (the `details` style of Improvements and Fixes), newest first
- [x] 4.2 `.agents/skills/create-changelog-announcement/SKILL.md`: "Add a patch to its minor's entry" uses `patches` and `since` and drops the hand-written body section; every patch release adds its version to `patches`, also when it has no user-visible lines; the text of a patch line does not name its version; "What the app shows" describes the new behavior; `.claude/agents/changelog-editor.md` matches
- [x] 4.3 Build the docs locally with a sample entry and check the page

## 5. Checks

- [x] 5.1 `pnpm lint-fix` in `web`; type check of `@agenta/navigation`, `@agenta/navigation-ui` and `@agenta/mobile`
- [x] 5.2 Run the unit tests of section 5 of the research file, plus `web/website/scripts/copy-releases.test.mjs` and the API releases tests (both unchanged, they must still pass)
- [ ] 5.3 Live check on a dev stack with a local feed (`AGENTA_RELEASE_FEED_URL`): running `v0.132.0`, a feed with a patch, a feed with a security patch, and cloud mode (not done in the build step; left for the QA run)
