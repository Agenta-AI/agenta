# Agenta design system

The design system for the Agenta frontend: the app in `web/mobile` (served at `/m`) and the `@agenta/*` packages. Read this file before any UI change. If a case is not covered, ask; do not invent a rule.

Each fact has one home:

| What                                                                                       | Where                                                      |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| The glossary, the principles, the layout and the patterns                                  | This file                                                  |
| The values: colors, text styles, sizes, radii, shadows, motion, and where each one is used | `packages/agenta-ui/src/foundation/design/theme.config.ts` |
| The rules, each with an ID, a reason, an Avoid and a Do, and the icon of each product term | `packages/agenta-ui/src/foundation/design/rules.json`      |
| A live Do and Avoid example for each rule                                                  | `/m/design-system`, which reads `rules.json`               |

## Glossary

One word for one thing. Use these words in code, comments, docs and reviews.

| Word           | Means                                                                                                                                 | Do not say                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Theme variable | A named value from `theme.config.ts`: `--muted`, `bg-muted`, `text-label`, `control-md`. `tokens.json` exports them for design tools. | token (the word stays only in the legacy script names and in `tokens.json`) |
| Kit            | The shared components: shadcn primitives in `@agenta/ui/ui` (`src/primitives/`), the parts built on them in `@agenta/ui/composed`.    | primitives library, shadcn folder                                           |
| Mark           | The square tile with an icon or a letter that stands for an entity. The component is `IconTile`.                                      | avatar, letter tile, icon tile                                              |
| Compact window | A window under 640px (`breakpoint-sm`). Medium is 640–1023px, expanded is 1024px and up.                                              | phone, small screen, mobile                                                 |
| Touch          | A coarse pointer (`pointer: coarse`). It is not a window size: a tablet is touch on a medium window.                                  | mobile                                                                      |
| Agent chat     | A chat with the agent about the open item. It opens in the right pane.                                                                | agent pane                                                                  |
| Alignment line | The left edge of the page title. Text, visible edges and the first Mark sit on it; only a hover fill hangs outside.                   | anchor line                                                                 |
| Hover fill     | `accent`, the one fill for hover.                                                                                                     | hover color                                                                 |

## Principles

1. **Theme variables name a job, not a look.** Write `bg-muted text-muted-foreground border-border-muted`. Never a hex value, a stock Tailwind color or an antd name.
2. **Components own their size.** A caller passes `size="sm"`. Height, padding, radius, text and icon size come from the component. `className` is for layout only.
3. **Tone separates areas, borders separate items.** An area that must stand apart gets a different surface (`muted` on `background`), not another border. One exception: a resizable edge (the sidebar, a side pane, the file tree, a split pane) keeps a `border-border-muted` line at rest and shows a thicker `ResizeEdgeLine` on hover and while dragging, the same everywhere (SURF-07). The inset layout, a choice in Preferences on a window of 1024px or wider, sets the page and the side pane as two cards on `muted`; nothing else gets that frame (SURF-08).
4. **One primary action per view.** Color points at one thing: the `default` (primary) button. Everything else is quiet.
5. **Hierarchy from weight and tone first, size last.** Weight shows rank, never state.
6. **Quiet, not loud.** No bold text, no thick lines, no large saturated fills, no heavy shadows. Emphasis comes from `foreground` against `muted-foreground`.
7. **The same thing looks the same everywhere.** An entity, an action or a list has one size, one label and one icon on every screen. Take it from the tables here, not from the screen you are on.
8. **Every view has four states:** loaded, empty, loading and error.

## Layout and windows

- A general page has the sidebar, the content column and the right pane. Its title row holds the title and the page actions, and no bar runs across the top.
- A workbench page (the session playground, the Builder, the Playground, the trace view) has a bar across the top and uses the full width, because it holds too many controls for a title row.
- The right pane is one slot in the layout that any page can fill: an item's details, the agent chat, a preview, help.
- The content column is centered. Lists are the widest, item pages and Home are narrower, and settings are the narrowest.
- Only the body scrolls.
- A component that sits in panes of different widths (a list, a card, the composer) adapts with container queries, not window media queries.

## Patterns

### Page

1. The title row: the title, a one-line description, and the page actions on the right.
2. A toolbar row: the search field, then filters.
3. Tabs, if the page has sibling views.
4. The content: a list, a settings form, or a session.

### List

One row shape: a Mark, a title, an optional meta line, an optional status badge, and up to two row actions.

The page layout and the body are separate, and each part is optional (LAYOUT-07):

- **Page layout** (`PageLayout`): the title, an optional description, an optional toolbar, and the body. Every general page uses it, with or without a table.
- **Toolbar** (`PageToolbar`): search, then filters, then an end slot (a view switch). Every part is optional; with none set, the row is not drawn.
- **Body**: whatever the page shows.
    - **List**: `ListTable`, with groups, counts and columns each optional; `ListTableNameCell` draws the Mark, the title and the meta line.
    - **Cards, forms and details**: forms use sections at `content-sm`; details use sections at `content-md`.

### Form and settings

- `Field` around every control: the label above (forms) or on the left (settings rows), the error below.
- One Save for the section, right-aligned. A switch that applies at once needs no Save.
- Focus is neutral (FORM-02). A focused field gets a 2px gray `ring` edge; a control on keyboard focus gets a 2px gray `ring` outline. Brand yellow and `primary` never mark focus.

### Session

- Tool calls are chips above the agent's answer.
- Message actions (copy, retry) show on hover, and always on the last turn.
- The Composer is pinned at the bottom, above the keyboard on a compact window.
- Running work shows as an `info` badge with a spinner, or a progress bar in the row.

### Compact window

- Page actions that do not fit in the compact header go in More.
- Top-level pages are Home, Agents, Automations, Skills, Sessions and Settings. Every other page has Back.
- Secondary screens (files, run details, settings pages) open as their own routes.

### Auth and error pages

One title and one illustration. Everything else follows the app rules.

## Working with the system

- No theme variable fits? Stop and ask for one. Do not write an arbitrary value.
- To change a value, edit `theme.config.ts` and run `pnpm --filter @agenta/ui generate:theme`. It writes the CSS and `tokens.json` (for design tools; the app does not read it).
- To add or change a rule, edit `rules.json` and add its Do and Avoid example to the guide. The guide test fails when a rule has no example or an example has no rule.
- Three checks run in the app's `pnpm lint`. `theme:check` fails when the generated CSS is stale, when `rules.json` is malformed, or when this file uses a word from the "Do not say" column. `design:ratchet` counts the patterns that a rule bans and fails when a count rises. ESLint bans a second icon library.
- Icons are Phosphor at one weight: `iconWeight` in `packages/agenta-ui/src/design/icons.ts` (regular, re-exported by `theme.config.ts`) plus a 1.6-unit outline (`iconStrokeWidth`), both set once by the `IconContext` provider in `mobile/src/pages/_app.tsx`. The provider adds `data-icon-stroke` to every icon, and one rule in `mobile/src/styles/globals.css` draws the outline in the icon's own color. Do not pass `weight` to an icon; pass `weight="fill"` only to show a state, and `undefined` for its off state (ICON-01). Phosphor ships fixed weights only (regular is a 16-unit line, bold 24, in a 256-unit box). Regular plus the outline gives a 17.6-unit line, about 27% lighter than bold: plain regular looks faint at 12 to 16px, and bold looks heavy. Change the weight in `icons.ts` and the CSS rule together. One exception: three-dot icons use `DotsIcon` and `DotsVerticalIcon` from `@agenta/ui/icons` (`packages/agenta-ui/src/icons/dots-icons.tsx`). They draw `DotsThree` and `DotsThreeVertical` bold at 16px. A regular dot is a 24-unit circle, so at 14px it is about 1.4px wide and reads as gray specks; bold at 16px makes it about 2.1px wide, and the row of dots stays no wider than the ink of a 14px icon. Do not import `DotsThree` or `DotsThreeVertical` directly, and do not pass them `size` or `weight`. Some Phosphor glyphs sit off-centre in their own box (bin, pins, pencil, key, person, check, book, folder, screen, carets). `packages/agenta-ui/src/icons/centred-icons.tsx` corrects each one once: beside a name, import them from `@agenta/ui/icons`.
- Old antd-era names still resolve through the legacy block in `mobile/src/styles/globals.css`, which shows the new name for each. Do not add new uses; replace them when you touch the code.
