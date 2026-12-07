# Tasks

## 1. SDK: tool declaration, defaults, permission

- [x] 1.1 Add `always_allow` to `PlatformOp` and the `suggest_replies` op (handler mode, read-only, closed schema, description) in `platform/op_catalog.py`; verify with an op catalog unit test of the resolved schema and the handler allowlist.
- [x] 1.2 Add `suggest_replies` to `AGENTA_TOOLS` and `DEFAULT_AGENTA_TOOLS`, and move `HOUSEKEEPING_TOOLS` plus `is_housekeeping_tool` into `tools/models.py`; verify with unit tests for the defaults and for the three wrapped name forms.
- [x] 1.3 Make `_permission` return `allow` for an `always_allow` op unless the author set `deny`; verify with unit tests for an `agenta_tools` ask entry, an authored ask platform entry, an ask default mode, and deny.

## 2. SDK: origin gate and final answer

- [x] 2.1 Add `origin` to `SessionContext` and read it in `_read_session_facts` (row origin, `manual` for no row, as the API reads an unrecorded origin, `None` for a bad shape); verify with session context unit tests.
- [x] 2.2 Drop `suggest_replies` from the resolved tool specs in the run handler unless the origin is `manual`; verify with a unit test of the filter for every origin.
- [x] 2.3 Make `trim_to_trailing_unit` skip housekeeping tool runs; verify with unit tests: answer then call keeps the answer; answer, call, then text keeps both.

## 3. API: handler and channel reply

- [x] 3.1 Add `SUGGEST_REPLIES_CALL_REF`, the arguments model and `handle_suggest_replies`, and register it; verify with handler unit tests for valid input (trimmed) and each invalid shape.
- [x] 3.2 Make `render.py` use the shared housekeeping list; verify with a unit test: answer, call, then text returns both lines for each name form.

## 4. Web: data and fold

- [x] 4.1 Add `findSuggestedReplies` in `@agenta/chat` (last tool part, `output-available`, `toolOutputRecord`, narrowed `readonly string[]`); verify with unit tests for JSON-text output, the three name forms, bad output, a failed part, the last call winning, and a stale call.
- [x] 4.2 Add `suggest_replies` to the fold's `HOUSEKEEPING` set and stop reasoning after `suggest_replies` from counting as work; verify with a `splitTurnActivity` unit test.
- [x] 4.3 Add `suggest_replies: "allow"` to the frontend `DEFAULT_AGENTA_TOOLS`; verify with the existing defaults test.

## 5. Web: card and settings

- [x] 5.1 Add `SuggestedRepliesCard` (quiet `MENU_ITEM` rows, dismiss with tooltip, theme tokens) and its i18n strings in all supported languages; verify with `pnpm i18n:check` and a render test.
- [ ] 5.2 Add `TurnSuggestedReplies` in `web/mobile` and render it in `TurnRow`; verify in a real `/m` session: card shows, a tap sends the reply, dismiss sends nothing.
- [x] 5.3 Show the Agenta tools settings row for this tool as on/off only and leave it out of the preset match; verify that "Always ask" still reads as "Always ask".

- [x] 5.4 Offer the first reply as the composer placeholder on keyboard devices, type it in on Tab or Right arrow in an empty composer, and close the card; verify with unit tests for the Tab rules and in a real `/m` session.

## 6. Integration checks

- [ ] 6.1 Run the touched unit test files and the lint and format gates for each area.
- [ ] 6.2 Run an end-to-end regression in the local stack: render, breakage attempts, tool confusion with `request_input`, child sessions and channel-like origins.
