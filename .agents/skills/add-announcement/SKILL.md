---
name: add-announcement
description: Use when adding a changelog entry, feature announcement or update that users should see in the app. In-app announcements now live in the What's New dialog in /m; this skill points to the workflow that generates it.
allowed-tools: Read, Edit, Grep, Glob
user-invocable: true
---

# Add an in-app announcement

The sidebar banner system of the classic app (`web/oss/src/components/SidebarBanners/`) was
deleted with the classic app. In-app announcements now show in the **What's New** dialog in
`/m` (`web/mobile/src/features/education/WhatsNewDialog.tsx`).

Its data is generated, never hand-edited:

1. Write the docs changelog entry under `docs/blog/entries/`.
2. Run `pnpm --filter @agenta/navigation generate:releases` (from `web/`). It writes
   `web/packages/agenta-navigation/src/releases/changelog.json`.
3. Commit the entry and the regenerated `changelog.json` in the same PR. CI runs
   `check:releases`.

A short message that is not a release (maintenance, a security notice) goes in
`web/packages/agenta-navigation/src/releases/notices.json`, which the published release feed
also serves.

For the full workflow (changelog page, What's New entry, roadmap, social drafts), use the
**`create-changelog-announcement`** skill.
