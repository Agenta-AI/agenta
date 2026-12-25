# docs/: Agenta documentation (Docusaurus)

## Changelog entries feed the release list

`web/packages/agenta-navigation/src/releases/changelog.json` is generated from the
version-tagged entries in `docs/blog/entries/`. The app bundles it, and the website publishes
it as `https://agenta.ai/releases.json`, which self-hosted instances download.

- Never edit `changelog.json` by hand.
- After you add or edit an entry, run `pnpm --filter @agenta/navigation generate:releases`
  from `web/` and commit the regenerated file in the same PR.
- CI runs `check:releases` and fails when the file does not match the entries.

Changelog writing and the full workflow: the `create-changelog-announcement` skill.

## Files for AI agents

`plugins/llms-txt/` writes `llms.txt`, the `llms-*.txt` bundles, `openapi.json` and a `.md`
file for every page when the site builds. It cleans MDX into plain Markdown in
`plugins/llms-txt/markdown.mjs`.

- A new top-level docs folder: add it to `SECTIONS` in `plugins/llms-txt/index.mjs`, or it
  lands under "Other pages".
- A new MDX component: if it holds content, map it in `cleanText` in `markdown.mjs`.
  Unknown tags are dropped and their children kept.
- The build fails if `llms.txt` grows past 100,000 characters.
- Test: `pnpm run test:llms-txt`.
