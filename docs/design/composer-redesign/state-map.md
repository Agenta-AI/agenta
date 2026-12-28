# Composer redesign · state map

Source: the "Redesign · Composer" page of the design canvas
(https://claude.ai/artifact/V6gjH7LrcQHo2cQpJMU6XC). Boards: `Redesign_Composer_Play`,
`Redesign_Composer_States`, `Redesign_Composer_States2`, `Redesign_Composer_Mobile`,
`Redesign_Composer_Spec`. The spec board wins over the other boards.

Every state below is one state of ONE composer: `ChatComposer` in `@agenta/chat`. No state has
a second component. Each row names the board, the component that draws it, and the props or
data that put the composer in it.

## 1. The one composer and its parts

| Part | File | Owns |
|---|---|---|
| `ChatComposer` | `agenta-chat/src/components/ChatComposer.tsx` | Shell, focus ring, bar order (`+` · model · mic · send), feature switches, error banner, dictation takeover |
| `ComposerFeatures` | `agenta-chat/src/components/composer/features.ts` | The typed switch set and its defaults |
| `ComposerPlusMenu` | `agenta-chat/src/components/composer/ComposerPlusMenu.tsx` | The `+` menu (kit `DropdownMenu`, sheet below 640px) |
| `ComposerModelMenu` | `agenta-chat/src/components/composer/ComposerModelMenu.tsx` | Model button + menu (type to filter with a "Filtering:" line, provider groups, Add a model provider). Moved from `web/mobile/src/features/chat/ComposerModel*` |
| `ComposerAgentChip` | `agenta-chat/src/components/composer/ComposerAgentChip.tsx` | Builder agent chip: empty, chosen, tile hover × |
| `PalettePanel` | `agenta-editor/src/rich-chat-input/plugins/PalettePanel.tsx` | THE list component: `/`, `@`, the Builder `/`, and the agent list from the chip |
| `MentionChipNode` | `agenta-editor/src/rich-chat-input/nodes/MentionChipNode.tsx` | File, folder and skill chips inside the draft |
| `ComposerAttachments` | `agenta-chat/src/components/ComposerAttachments.tsx` | The file card row: uploading, done, failed |
| `ComposerQuotes` | `agenta-chat/src/components/ComposerQuotes.tsx` | The quote block |
| `ComposerError` | `agenta-chat/src/components/composer/ComposerError.tsx` | The banner inside the composer (send failed, microphone denied) |
| `ComposerRecorder` | `agenta-chat/src/components/composer/ComposerRecorder.tsx` | Dictation: dot, timer, wave, Cancel, Done |
| `fileName.ts` | `agenta-chat/src/assets/fileName.ts` | `truncateFileName(name, max)` |

Kit parts (`@agenta/ui`), built once and used by every menu:

| Kit part | File | Used by |
|---|---|---|
| `MenuGlide` (row hover glide) | `agenta-ui/src/primitives/menu-glide.tsx` | `DropdownMenuContent`, `SelectContent`, `ComboboxContent`, `CommandList`, `ContextMenuContent`, `PalettePanel`, the model list |
| `MENU_SURFACE` (1px border, light shadow) | `agenta-ui/src/primitives/menu-item.ts` | Every menu content and the palette |
| `MenuSheet` + `SheetHandle`, drag to close | `agenta-ui/src/primitives/menu-sheet.tsx` | the `+` menu, and `ComposerPopover` below 640px |
| `ComposerPopover` | `agenta-chat/src/components/composer/ComposerPopover.tsx` | model and agent menus: a popover on desktop, a `MenuSheet` below 640px |

## 2. Feature switches

```ts
interface ComposerFeatures {
    attachments: boolean // + Upload files / Add a folder, paste, drop, file cards
    dictation: boolean // mic, recorder
    quotes: boolean // quote block
    agentChip: boolean // Builder agent chip
    modelPicker: boolean // model button + menu, /model
    slash: boolean // "/" list, + Commands and skills
    mention: boolean // "@" list, + Mention a file
}
```

All default to `true`. A host passes `features={{...}}` with only the switches it turns off.
A switch that is off removes the control, its menu row, its key and its handler. Nothing is
rendered hidden.

| Host | File | attachments | dictation | quotes | agentChip | modelPicker | slash | mention |
|---|---|---|---|---|---|---|---|---|
| Session (playground) | `web/mobile/src/features/chat/Composer.tsx` | on | on | on | off | on | on | on |
| Home | `agenta-home-ui/src/HomeTaskComposer.tsx` | on | on | off | off | off | off | off |
| Builder page | `web/mobile/src/features/builder-page/BuilderPageChat.tsx` | on | on | on | on | on | on (Commands, Agents) | on |
| Builder side panel | `web/mobile/src/features/builder/BuilderChat.tsx` | on | on | on | off | on | off | on |
| Right-side pane | `web/mobile/src/features/automations/AutomationRunConversation.tsx` | on | on | on | off | on | on | on |

## 3. Desktop states (boards `States` and `States2`, 720px)

| # | State (`st=`) | Board | Component | Props / data that put it there | Motion |
|---|---|---|---|---|---|
| 1 | `rest` | States · Base | `ChatComposer` | empty draft, not focused | none |
| 2 | `focused` | States · Base | `ChatComposer` | field focus | border to 28% ink (fast), 3px 5% halo (base), ease-out |
| 3 | `typing` | States · Base | `ChatComposer` | draft not empty → Send filled | none |
| 4 | `send-tip` | States · Base | kit `Tooltip` on Send | hover 400ms or focus: "Send ↵ · New line ⇧↵" | tooltip fades in fast |
| 5 | `plus` | States · Add menu | `ComposerPlusMenu` | `+` clicked; rows Upload files, Add a folder, divider, Mention a file (@), Commands and skills (/) | unfold scaleY .8→1 base; `+` turns 45° base |
| 6 | `slash` | States · Slash | `PalettePanel` | `/` at start or after a space; Commands, then Skills; footer `↑↓ move · ↵ select · esc close` | none (MICRO-04) |
| 7 | `slash-skill` | States · Slash | `PalettePanel` | query `tri`; match underlined; pick → skill chip | chip fades in, scale .9→1 fast |
| 8 | `slash-empty` | States · Slash | `PalettePanel` | no match: one 32px row "No command or skill matches “zzq”" | none |
| 9 | `mention` | States · @ | `PalettePanel` | `@`: Recent, then Files; file-text and folder icons; footer verb "insert" | none |
| 10 | `mention-query` | States · @ | `PalettePanel` | query: one Files group | none |
| 11 | `pills` | States · @ | `MentionChipNode` | file and skill chips in the draft (20px, secondary, 12px icon); Backspace after a chip removes it | chip pop |
| 12 | `sent` | States · @ | transcript user message | the sent message keeps the chips | fade + rise 4px base |
| 13 | `model` | States · Model | `ComposerModelMenu` | model button clicked; typing filters the list (a "Filtering:" line, no search box), provider groups, check on current, divider, Add a model provider | unfold base; caret 180° fast |
| 14 | `dictating` | States2 · Dictation | `ComposerRecorder` | mic clicked or `Ctrl Option`; red dot, timer, 28 bars from the mic level, muted settling words, Cancel (esc), Done (↵) | recorder fade + rise 4px base; dot 1.5s pulse |
| 15 | `uploading` | States2 · Files | `ComposerAttachments` | file `status: uploading`; card fill = %, 1px leading edge; Mark spins circle-notch; "Uploading · 62%" | fill width base per step; spin 0.8s linear |
| 16 | `uploaded` | States2 · Files | `ComposerAttachments` | `status: done`; meta "PDF · 2.4 MB"; Mark hover/focus → × (remove) | fill fades base; icon pop base; image blur 6px→0 slow; × fast |
| 17 | `upload-failed` | States2 · Files | `ComposerAttachments` | `status: error` or rejected; 45% red border, warning Mark, "Too large · limit 25 MB" | none |
| 18 | `quote` | States2 · Quote | `ComposerQuotes` | a staged quote: 2px bar, source line, two lines, × | fade + rise 4px base |
| 19 | `error` | States2 · Error | `ComposerError` | send refused (`failureReason`) or mic denied; draft stays; Try again; × | fade + rise 4px base |
| 20 | `builder-empty` | States2 · Builder | `ComposerAgentChip` | Builder, no agent: dashed "Choose an agent" chip with robot icon | none |
| 21 | `builder-agent` | States2 · Builder | `ComposerAgentChip` | agent chosen: tile (agent icon + `data-*` color), name, caret; no trailing × | none |
| 22 | `builder-chip-x` | States2 · Builder | `ComposerAgentChip` | hover or focus the tile: icon → × (fast); tooltip "Remove agent ⌫" | icon .6 fade, × .6→1 fast |
| 23 | `builder-slash` | States2 · Builder | `PalettePanel` | Builder `/`: Commands, then Agents; check on the current agent | none |
| 24 | `builder-picker` | States2 · Builder | `PalettePanel` | chip name clicked: only the Agents group; footer verb "switch" | none |

Run states that the boards keep from today and that stay in the same composer: `sending`
(spinner in Send), `streaming` (Send becomes Stop), `stopping`,
`waitingOnUser` placeholder, model needs setup (`sendDisabled`).

## 4. Mobile states (board `Mobile`, 375px, touch)

| # | State | Component | Differs from desktop |
|---|---|---|---|
| M1 | `typing` | `ChatComposer` | full width, 8px from the edges; 14px text; 28px controls |
| M2 | `plus` | `ComposerPlusMenu` → `MenuSheet` | bottom sheet; 24% ink scrim; handle 36×4 at 16% ink; drag down closes; no key hints |
| M3 | `slash` | `PalettePanel` | stays inline above the field; no footer; about 4½ rows; rows keep two lines; 4px between rows |
| M4 | `mention` | `PalettePanel` | as M3, files and folders only |
| M5 | `model` | `ComposerModelMenu` → sheet | type to filter (no search box), groups, Add a model provider |
| M6 | `dictating` | `ComposerRecorder` | wave 84px |
| M7 | `uploaded` | `ComposerAttachments` | cards scroll sideways, never wrap; trailing 20px × |
| M8 | `error` | `ComposerError` | same banner |
| M9 | `quote` | `ComposerQuotes` | same block |
| M10 | `builder-agent` | `ComposerAgentChip` | tile, name, trailing ×; no caret |
| M11 | `builder-picker` | `PalettePanel` in the sheet | agent rows, icons, colors |
| M12 | `builder-slash` | `PalettePanel` | inline: Commands, then Agents |

"Touch" means `matchMedia("(pointer: coarse)")`. "Compact" means `matchMedia("(max-width: 639px)")`.

## 5. Keys (spec section 4)

| Key | When | Result | Owner |
|---|---|---|---|
| Enter | field, no list open, hardware keyboard | send | `SubmitPlugin` |
| Shift Enter | field | new line | `SubmitPlugin` |
| `/` `@` | start or after a space | open the list | `CommandPalettePlugin` |
| ↑ ↓ | list open | move, wrap at both ends; field keeps focus (`aria-activedescendant`) | `CommandPalettePlugin` |
| Enter | list open | pick | `CommandPalettePlugin` |
| Esc | list or menu open | close; focus stays in the field or returns to the trigger | plugin / kit |
| Backspace | empty field with chips | remove the last chip | `MentionChipNode` (Lexical default) |
| Backspace | empty field, Builder, agent chosen, no chips | remove the agent | `ChatComposer` |
| Ctrl Option | field | start dictation | `ChatComposer` |
| Enter / Esc | recording | Done / Cancel | `ComposerRecorder` |
| Tab order | | agent tile, agent name, field, `+`, model, mic, send | DOM order |

## 6. Accessibility (spec section 5)

- Field: `role="combobox"`, `aria-expanded`, `aria-controls`, `aria-activedescendant` while a list is open. List: `role="listbox"`; rows `role="option"`, `aria-selected` on the active row.
- `+` menu: `role="menu"` with `menuitem` rows (kit).
- Current model and agent: drawn check plus a visually hidden "current".
- Agent tile: button "Remove the agent". Name: button "Agent: {name}. Change the agent", `aria-expanded`.
- File card: remove button "Remove {full file name}"; the title holds the full name; `role="progressbar"` with `aria-valuenow` while uploading.
- Error banner: `role="alert"`; Try again is a button.
- Dictation: polite live region says "Recording" on start; the timer is not announced.
- Reduced motion: every motion has its end state; the kit classes handle `prefers-reduced-motion` in one place.

## 7. What goes away (dead or duplicated today)

| Today | Why it goes |
|---|---|
| Paperclip button | replaced by `+` |
| Key-hint chips in the bar (`ShortcutHint`) | shortcuts live in tooltips and menu footers |
| `AttachmentCard`, `AttachmentCardGrid` (square tiles in the composer) | replaced by the 48px file card row |
| `ComposerRejections` strip | a rejected file is a failed card |
| `QuoteTiles` and the unused default `ComposerQuotes` wrapper | replaced by the quote block |
| `MicPermissionNotice` | the error banner |
| `VoiceInputButton` mode menu, `RecordingBar`, voice-message wiring (`VOICE_MESSAGE_MODE_ENABLED = false`) | dictation is the only mic action; the message mode is unreachable |
| `ComposerModelButton`, `ComposerModelPanel`, `useModelPanelPlacement` (mobile) | `ComposerModelMenu` in `@agenta/chat` |
| `AgentPicker` + `chipClass` chip (Builder page) | `ComposerAgentChip` + the palette |
| Hand-made `HintKey` keycap | kit `Kbd` |
| Host-positioned `PermissionsPickerPanel` | opens as a second level of the same list |
| Duplicated voice block in `HomeTaskComposer` and `Composer` | moved inside `ChatComposer` |

## 8. Open points decided here

- **Add a folder** opens a directory picker (`webkitdirectory`) and stages its files through the
  same attachment engine.
- **Send failed** reads the host's refused-send reason (`LiveConversation` `failureReason`).
- **Skill chip** serializes to the same `/token` text the palette inserts today; file and folder
  chips serialize to inline code, so the transcript's file-chip resolution keeps working.
- **`EmbedComposer`** (`web/mobile/src/features/embed/`) is a separate textarea composer for the
  public embed. It is listed here so it is not hidden; whether it moves onto `ChatComposer` is
  decided in the build step that touches it.
