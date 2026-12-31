<!-- review-loop: design=73bcef09d39b lenses=simplify,naming -->

**Review loop result** for design `73bcef09d39b` on repo commit `e37e553b4ad4084558ad007ed6a3c085c7a39d01` (release/v0.131.4), 2 rounds.

| Lens | Round 1 | Round 2 (final) |
| --- | --- | --- |
| Simplify (Codex) | Low | Low |
| Naming (Opus) | Medium | not run (round 2 runs Codex only) |
| Naming (Codex) | Low | Low |

**Fixed:**
- The new list of versions was called "missing" while the existing list of releases is "not installed". The new names are `NewerVersion`, `newerVersions`, `notInstalledVersionsAtom` and the option `notInstalledVersions`. The counts in the update row and the upgrade box count versions. The tags and the security count stay per release, and the design says why (design.md, Decision 3).
- The `Release` doc comment now says that one release holds the notes of its patches. The design says how "release" and "version" map (Decisions 1 and 3).
- The meaning of `patches` is written on the field: a patch with its own entry (a security fix) is not listed (design.md field roles, spec requirement 1).
- Two helpers in `feed.ts`, `newestVersion` and `isLaterPatch`, own the two version rules in the app. The generator keeps its own copy, as it does today for the version pattern (Decisions 2 and 3, task 2.2).
- The design assumed one answer to the open question about a patch with no lines. A new section "Open question 1" shows what changes under each answer. The spec requirements now hold for both answers, and the proposal and tasks no longer assume answer A.

**Kept on purpose (all reviewers):** the derived version list, the conditional feed-copy rule (a stale feed must not replace newer bundled notes), the docs block built from frontmatter, and the additive feed fields, which old apps ignore.

**Decided after the loop:** Open question 1 (a patch with no user-visible lines) is decided as answer A, now design.md Decision 1a. The CEO also chose a version chip on patch lines in the "What's new" window and a folded group per patch version on the docs page.
