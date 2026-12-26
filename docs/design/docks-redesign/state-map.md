# Docks redesign: state map

Source: design board "Redesign · Docks" (Docks redesign 1–13, Phone, Motion, Coverage 1–5, Spec).
The Spec board wins over every other board. This file maps every frame on the boards to the code
that draws it, and every coverage id to a state.

## One dock system

| Layer | Where | What |
|---|---|---|
| Kit parts | `@agenta/ui/dock` | `DockRow` (36px one-line, 48px two-line), `DiffBox`, `DockBanner` (error, warning, info), `IconSegment` + `ScopeSegment`, height ease (`AutoHeight` with `ease-out`). `BottomSheet` stays in `@agenta/ui/phone`. |
| Shell | `@agenta/chat/dock` `DockShell` | Header (mark, name, meta, badge or `headerEnd`, phone `···`), body (cap 236px, phone 320px, bottom fade), banner slot, footer (start: checkbox, status line or Back; end: buttons). Phases: waiting, busy (fallback), ended (dimmed, outcome tag, "… Closing."), read-only (lock line). Region label "<status>: <name>", polite live regions, `aria-busy`. ⌘↵ = primary, Esc = dismiss, front dock only, never from the composer. |
| Stack | `@agenta/chat/dock` `DockStack` | Order approvals → other sessions → secrets → questions → connections. Front dock whole, every other dock an edge (6px steps, 8px narrower each side; 2 on a phone). Hover/focus edge rises to 30px with name + waiting badge. Tab-reachable, ↵ / click brings forward, ⌥↓ / ⌥↑ cycle. A new request takes the front only when the user is not working in the front dock; else its edge rises once with a dot. |
| Answers | `useDockAnswer` | Eager close: the dock folds at once and stays mounted (inert) until the request leaves; a failed call brings it back with the same values and an error banner. `busy` exists only for a caller that cannot close at once. |
| Features | `DockFeatures` | `{alwaysAllow, scopeSegment, childApprovals, batchApprovals, details, phoneSheet}`, all on by default, set per host through `DockFeaturesProvider`. |
| Renderers | `@agenta/chat/dock` | `ApprovalDock` (this chat and another session), `ChangeDock` (Builder agent changes), `QuestionDock`, `SecretDock`, `ConnectionDock` (app sign-in), `ProviderKeyDock` (gateway provider key). |
| Host | `web/mobile` `LiveConversation` | Builds the dock list once for every host: playground, Home, Builder, right-side pane, automation run, embed, phone (< 640px). |

Deleted: `ApprovalCard`, mobile `ApprovalDock`, `ChildSessionApproval`, mobile `DockStack`,
`SecretRequestDock`, the chat `ConnectionDock`, `ElicitationDock`, `ChangeCallGroups`,
`PersonalAccountsCard` and its wiring, the inline Connect/Not now of the gateway widget, the
question hold timer.

## Decisions fixed by the request

- An answer closes the dock at once. Busy is a fallback. A failed call brings the dock back with its banner.
- No waiting badge on the front dock. Step counts are a neutral badge. Outcome tags only on docks that close on their own.
- Banners only for failures the user must act on. A dock that closes on its own puts its reason in the footer line ("… Closing."). A field problem shows under the field.
- Every height change eases over duration-base with ease-out; content fades in or out; reduced motion has no motion.
- "Always allow this tool" is per tool, writes the tool's permission in the agent config, and shows only with edit_workflows.
- Secret and connection scope default: private agent = Only you, shared agent = Project. The app passes the scope to `createToolConnection`.
- Sending a message discards this chat's docks only, never another session's approvals. (Board 13 `s-steer` says "other sessions included"; the Spec and this decision win.)
- Access: edit_secret to add secrets, edit_tools to connect, edit_workflows for Always allow; read-only reasons from `sessionReadOnly.ts`.

## States

Columns: state id (`@dark` theme, `@narrow` window, `phone:` the phone board) → board → component → props → coverage ids.

| State | Board | Component | Props | Coverage |
|---|---|---|---|---|
| `ap-single` | 1, Motion | ApprovalDock | `approvals=[one]` · shell `phase="waiting"` · footer Deny (dismiss) / Approve (primary) | A-002 A-003 A-008 A-014 A-026 A-027 A-028 A-037 A-038 A-039 A-040 A-057 A-059 A-061 A-062 A-063 A-065 A-084 S-002 S-026 S-052 |
| `ap-details` | 1, Motion | ApprovalDock | `details` open (local) · MessageBox `open` | A-041 A-042 A-043 A-044 A-046 A-047 |
| `ap-details-many` | 1 | ApprovalDock | MessageBox `open`, 8 detail lines · body caps 236px + bottom fade | A-045 |
| `ap-tool-kinds` | 1 | ApprovalDock | `describeApproval` sentence per tool (start session, schedule, trigger, file, app action) · `meta` = asker when not this chat's agent | A-029 A-030 A-031 A-032 A-033 A-034 A-035 A-036 A-050 |
| `ap-raw` | 1 | ApprovalDock | source `mcp` → `McpServerMark` + server name, meta "external server" · Always allow → `mcpPolicy` | A-036 A-037 A-046 A-066 A-068 |
| `ap-raw-own` | 1 | ApprovalDock | source `agent` → agent mark, meta "built into this agent" · Always allow → `entryPermission` | A-036 A-066 |
| `ap-no-always` | 1 | ApprovalDock | `canEditAgent=false` (no edit_workflows) → no checkbox | A-064 |
| `ap-tip` | 1 | ApprovalDock | Tooltip on Approve/Deny with `ShortcutKeys` (front dock only) | A-062 A-074 A-075 A-076 A-077 A-080 A-084 S-036 S-038 S-039 UA-01 UA-03 |
| `ap-always` | 1 | ApprovalDock | `features.alwaysAllow` + grantable → footer-start Checkbox "Always allow this tool"; grant on Approve only | A-065 A-066 A-067 A-068 A-069 A-071 A-072 A-073 UA-10 |
| `ap-batch` | 1, Motion | ApprovalDock | `approvals.length>1` · title "Approve N steps" · `DockRow` per step with ✕ ✓ (hover/focus; always on phone) · Deny all / Approve all | A-021 A-048 A-049 A-050 A-051 A-052 A-053 A-055 A-073 |
| `ap-batch-one` | 1 | ApprovalDock | row answered → `DockRow state="denied"` dimmed · title "Approve N more steps" · Deny the rest / Approve the rest | A-053 A-054 A-113 UA-09 |
| `ap-batch-row-busy` | 1 | ApprovalDock | fallback: `DockRow busy` spinner + "Approving" | A-064 A-074 A-075 |
| `ap-batch-row-error` | 1 | ApprovalDock | `DockRow state="error"` "Not sent", keeps ✓ ✕ | A-064 |
| `ap-one-exec` | 1 | ApprovalDock | server cancels older turns' open approvals when a turn pauses; dock holds one turn | A-056 |
| `n-ready` | 11 | ConnectionDock | app Mark + name · `ScopeSegment` (personal accounts on + edit_tools) · Skip / Connect <App> | N-005 N-006 N-007 N-021 N-022 N-023 N-032 N-035 N-036 N-041 N-042 S-023 |
| `n-ready-shared` | 11 | ConnectionDock | shared agent → Project default; scope passed to `createToolConnection` | N-012 |
| `n-resolving` | 11 | ConnectionDock | mark pulses, Connect spinner | N-005 N-009 N-033 |
| `n-connecting` | 11, Motion | ConnectionDock | footer-start spinner line "Waiting for the sign-in window" + Open it again · Cancel | N-008 N-009 N-010 N-011 N-020 N-043 N-050 UN-06 |
| `n-blocked` | 11 | ConnectionDock | error banner, primary Connect <App> | N-016 N-018 |
| `n-failed` | 11 | ConnectionDock | error banner, primary Try again | N-017 N-018 N-019 N-029 N-048 UN-01 |
| `n-cancelled` | 11 | ConnectionDock | info banner, Connect ready | N-010 N-011 N-047 |
| `gone-n` | 11 | DockStack | eager close | N-013 N-014 N-015 N-021 N-028 N-046 |
| `n-timeout` | 11 | ConnectionDock | error banner after 180s | N-012 |
| `n-declining` | 11 | ConnectionDock | fallback busy Skip | — |
| `n-lost` | 11 | ConnectionDock | `ended={tag:"Connected elsewhere"}` | UN-07 |
| `n-gateway` | 11 | ProviderKeyDock | gateway `target` → provider key; no scope segment | N-040 UN-02 |
| `n-gateway-locked` | 11 | ProviderKeyDock | no edit_secret → lock line + Skip | N-012 |
| `n-locked` | 11 | ConnectionDock | no edit_tools → lock line + Skip | N-012 |
| `n-project-only` | 11 | ConnectionDock | personal accounts off → meta "for this project" | N-012 |
| `n-fallback` | 11 | ConnectionDock | no logo → PlugsConnected tile | N-033 N-034 N-037 N-038 N-039 UN-05 |
| `n-batch` | 11 | ConnectionDock | meta "1 of 3" from `useConnectionDock` position/total | N-043 N-053 S-054 UN-09 |
| `ap-no-composer` | 12 | host | no composer → last element pads safe area | A-006 A-023 A-024 S-028 S-031 |
| `ap-single@dark` | 12 | ApprovalDock | `approvals=[one]` · shell `phase="waiting"` · footer Deny (dismiss) / Approve (primary) | S-050 |
| `q-step@dark` | 12 | QuestionDock | `layout="one"` · badge "Question 2 of 4" · footer Back / Skip / Next · pick moves on (Next motion) | S-050 |
| `k-menu@dark` | 12 | SecretDock | banner actions focus order | S-050 |
| `s-many@dark` | 12 | DockStack | every entry behind is an edge (phone: 2) | S-050 |
| `ap-error@dark` | 12 | ApprovalDock | `failure` from `useDockAnswer` → `DockBanner tone="error"` "Your answer did not go through…" | A-099 |
| `ap-readonly@dark` | 12 | ApprovalDock | `access={kind:"read-only", reason:"viewer"}` → lock line "Waiting for Maya or someone who can send in this chat." | A-123 |
| `ch-open@dark` | 12 | ChangeDock | row open → `DiffBox` full width | A-147 |
| `k-modal@dark` | 12 | AgentSecretAttachmentModal | Use another dialog; phone → bottom sheet | K-141 |
| `ap-single@narrow` | 12 | ApprovalDock | `approvals=[one]` · shell `phase="waiting"` · footer Deny (dismiss) / Approve (primary) | UA-12 |
| `s-two` | 13, Motion | DockStack | two entries; edge rises on hover/focus with name + waiting badge | S-003 S-012 S-051 |
| `s-fold-next` | 13 | DockStack | answer folds front; next comes from its edge | S-016 |
| `s-many` | 13 | DockStack | every entry behind is an edge (phone: 2) | A-015 A-016 A-017 A-019 K-006 K-007 K-008 Q-009 Q-010 Q-011 Q-012 S-004 S-005 S-006 S-007 S-013 S-014 S-019 S-020 S-021 S-022 S-023 S-024 S-025 S-039 S-053 |
| `s-busy-behind` | 13 | DockStack | edge shows `busyLabel` + spinner | S-053 |
| `s-focus` | 13 | DockStack | Tab reaches edges before front; ↵ brings forward | A-084 Q-084 Q-186 |
| `s-two-q` | 13, Motion | DockStack | question brought forward | N-026 Q-013 S-015 |
| `s-two-n` | 13 | DockStack | transcript "Connect GitHub below" → `bringForward` | N-044 N-045 N-051 N-052 S-054 |
| `s-new` | 13 | DockStack | new entry while front is focused/dirty → stays behind, edge rises once with dot | N-024 N-025 Q-014 S-008 S-009 S-010 S-018 S-038 UN-04 |
| `s-next` | 13, Motion | DockStack | next dock unfolds; edges move 200ms | A-054 K-009 K-010 Q-015 Q-016 S-016 S-017 |
| `s-strip` | 13 | Composer | reconnecting alert inside the composer | S-043 |
| `s-steer` | 13 | Composer + host | Send tooltip "Send and skip N requests in this chat"; discards this chat's docks only | A-081 A-116 K-013 N-030 Q-232 Q-247 Q-248 Q-249 S-029 S-032 S-035 S-037 UA-08 UN-10 |
| `s-steer-failed` | 13 | Composer | error + text kept | A-089 A-117 N-031 Q-250 UA-05 UN-03 |
| `s-locked` | 13 | host | only read-only approvals show | A-120 K-003 N-003 P-005 Q-003 S-040 |
| `ap-responding` | 2, Motion | ApprovalDock | fallback `busy={action:"approve"}` → spinner + "Approving", rest off | A-010 A-070 A-082 A-083 A-097 |
| `ap-denying` | 2 | ApprovalDock | fallback `busy={action:"deny"}` | A-083 A-097 |
| `ap-batch-responding` | 2 | ApprovalDock | fallback `busy={action:"approveAll"}`; rows dim | A-011 A-055 A-097 |
| `ap-batch-many` | 2 | ApprovalDock | 12 rows · list caps 176px + fade | A-048 |
| `gone-answered` | 2, Motion | DockStack | `useDockAnswer` eager close: shell folds (120ms) and stays mounted, inert, until the request leaves | A-010 A-011 A-013 A-022 A-071 A-086 A-098 A-100 A-101 A-113 A-114 A-118 S-034 UA-07 |
| `ap-error` | 2, Motion | ApprovalDock | `failure` from `useDockAnswer` → `DockBanner tone="error"` "Your answer did not go through…" | A-012 A-099 A-102 A-104 A-105 A-106 A-107 A-110 A-112 A-117 UA-04 |
| `ap-error-granted` | 2 | ApprovalDock | grant saved before failure → no checkbox, footer-start muted "Always allow is already saved." | A-064 |
| `ap-lost` | 2 | ApprovalDock | `ended={tag:"Answered elsewhere", line:"… Closing."}` → dimmed, no buttons, auto-hide after 2s | A-103 A-108 A-109 A-111 A-119 |
| `ap-redirect` | 2 | ApprovalDock | composer has text (`composerDraft`) → Approve `variant="outline"`; no in-dock field | A-058 A-078 A-085 A-086 A-087 A-088 A-090 A-091 A-092 A-093 A-094 A-095 A-096 S-033 |
| `ap-readonly` | 2 | ApprovalDock | `access={kind:"read-only", reason:"viewer"}` → lock line "Waiting for Maya or someone who can send in this chat." | A-005 A-020 A-079 A-120 A-121 A-122 A-123 A-124 A-125 A-127 A-128 A-129 A-130 S-040 |
| `ap-ro-owner-left` | 2 | ApprovalDock | `reason:"owner_left"` lock line | A-208 |
| `ap-ro-no-owner` | 2 | ApprovalDock | `reason:"no_owner"` lock line | A-208 |
| `ap-ro-private-agent` | 2 | ApprovalDock | `reason:"private_agent"` lock line | A-208 |
| `ap-ro-unknown` | 2 | ApprovalDock | `access={kind:"unknown"}` → "Could not check if you can answer." + Try again (footer right) | A-208 |
| `none-viewer-waiting` | 2 | host (LiveConversation) | viewer: no question/secret/connection docks; ReadOnlyComposerSlot says what the agent waits for | A-208 |
| `ap-access-loading` | 2 | ApprovalDock | `access={kind:"checking"}` → buttons off + "Checking who can answer" (same footer height) | A-126 A-207 |
| `ch-update` | 3, Motion | ChangeDock | one `edit_agent_config` gate · title "Save N changes to <agent>" · `DockRow` (caret, label, summary) per change | A-131 A-132 A-136 A-137 A-139 A-143 A-146 A-147 A-148 A-149 A-151 A-152 A-154 A-156 A-158 A-159 A-160 A-161 A-163 |
| `ch-open` | 3 | ChangeDock | row open → `DiffBox` full width | A-150 A-164 A-172 A-173 |
| `ch-long` | 3 | ChangeDock | `DiffBox` 6 lines + "⋯ N unchanged lines" + "Show the full change (N lines)" | A-145 A-165 A-166 A-167 A-168 A-169 A-174 |
| `ch-sheet` | 3 | ChangeDock | full change in kit `Dialog` (phone: `BottomSheet`), risk `DockBanner tone="warning"`, Done | A-169 |
| `ch-value` | 3 | ChangeDock | value change in `DiffBox` (− old, + new, plain names) | A-153 A-154 A-176 A-177 A-178 |
| `ch-create` | 3 | ChangeDock | `create_agent` · agent mark, meta visibility · primary "Create agent" | A-133 A-138 A-139 A-179 A-180 A-181 |
| `ch-remove` | 3 | ChangeDock | `removesOnly` → primary `variant="destructive-ghost"` "Remove tool" | A-060 A-155 A-182 |
| `gone-ch` | 3 | DockStack | eager close | A-144 |
| `ch-conflict` | 3 | ChangeDock | `latest>base` → `ended={tag:"Cancelled"}` deny with reason, auto-hide 2s | A-162 |
| `ch-approving` | 3 | ChangeDock | fallback busy on primary | A-144 |
| `ch-save-failed` | 3 | ChangeDock | `failure` banner "The connection dropped, so the changes did not save." | A-144 |
| `ch-refused` | 3 | ChangeDock | `cannotApply` → `ended={tag:"Cancelled"}` | A-141 A-157 |
| `ch-proposed` | 3 | ChangeDock | `proposedValues` → muted note above rows | A-140 A-194 A-213 |
| `ch-grouped` | 3 | ChangeDock | several gates → "N changes to M agents", group label per agent, rows closed, Deny all / Approve all | A-134 A-188 A-189 A-190 A-191 A-192 A-195 A-196 A-197 A-198 |
| `ch-group-conflict` | 4 | ChangeDock | one group conflicts → note under group, primary approves the rest | A-193 |
| `ch-empty` | 4 | ChangeDock | no changes → warning banner, primary "Don't save", ghost "Save anyway" | A-135 A-142 A-183 UA-06 |
| `child` | 4 | ApprovalDock | `asker={kind:"session", name, owner}` · title = session name, meta "Maya's session" · no Always allow · own dock per session (`features.childApprovals`) | A-007 A-018 A-199 A-200 A-201 A-202 A-203 A-206 A-209 A-210 A-211 S-020 S-027 |
| `child-viewer` | 4 | ApprovalDock | asker + `access read-only` lock line | A-207 A-208 |
| `child-loading` | 4 | ApprovalDock | asker + `access checking` | A-207 |
| `child-access-failed` | 4 | ApprovalDock | asker + `access unknown` → error banner + Try again | A-207 |
| `child-untitled` | 4 | ApprovalDock | asker, no tool name → primary "Open session", Deny stays, no Approve | A-204 A-205 A-212 UA-02 |
| `q-pick` | 5, Motion | QuestionDock | one pick-one · `OptionRow`s (number, label, description) · header × skip (`DockShell headerEnd`) · click sends | Q-008 Q-025 Q-026 Q-027 Q-047 Q-052 Q-053 Q-054 Q-057 Q-059 Q-099 Q-128 Q-131 Q-132 Q-133 Q-134 Q-136 Q-137 Q-138 Q-139 Q-148 Q-150 Q-208 Q-209 Q-213 Q-219 Q-220 Q-223 Q-224 Q-225 Q-227 Q-229 Q-231 Q-236 Q-242 |
| `q-oneshot` | 5 | QuestionDock | keyboard selection → Send answer appears | Q-101 Q-102 |
| `q-pick-sending` | 5 | QuestionDock | fallback busy row spinner | Q-089 Q-100 Q-149 |
| `gone-q` | 5 | DockStack | eager close | Q-017 Q-046 Q-074 Q-098 Q-205 |
| `q-pick-error` | 5 | QuestionDock | `failure` banner, picked row stays selected | Q-021 |
| `q-lost` | 5 | QuestionDock | `ended={tag:"Answered elsewhere"}` | Q-021 |
| `q-other` | 5 | QuestionDock | last row is the Other field; Send answer while it has text | Q-104 Q-140 Q-141 Q-142 Q-143 Q-144 Q-192 Q-222 |
| `q-yesno` | 5 | QuestionDock | boolean → two rows Yes/No, keys 1 2 | Q-129 |
| `q-multi` | 5 | QuestionDock | pick-any · Checkbox rows, no numbers · footer count · Send answers | Q-123 Q-130 Q-135 Q-221 Q-226 |
| `q-many` | 5 | QuestionDock | list caps ~4 rows + fade, cursor scrolls into view | Q-145 Q-146 Q-147 |
| `q-text` | 5 | QuestionDock | `Input` control-md | Q-060 Q-125 Q-126 Q-127 Q-151 Q-152 Q-153 Q-154 Q-155 Q-210 |
| `q-long` | 5 | QuestionDock | `AutosizeTextarea` 3→8 rows | Q-156 Q-157 Q-158 |
| `q-number-error` | 5 | QuestionDock | range hint under question, error under field | Q-109 Q-110 Q-111 Q-121 Q-122 Q-159 Q-160 |
| `q-list` | 5 | QuestionDock | `ElicitationChips` duplicate warning | Q-124 Q-161 Q-162 Q-163 Q-164 Q-165 Q-166 Q-167 Q-168 Q-169 |
| `q-date` | 5 | QuestionDock | kit DatePicker field | Q-170 Q-172 Q-173 Q-174 Q-175 Q-211 |
| `q-date-set` | 5 | QuestionDock | value shown | Q-171 Q-173 |
| `q-longtext` | 6 | QuestionDock | message clamps 3 lines + Show all | Q-047 Q-048 Q-061 |
| `q-asker` | 6 | QuestionDock | `asker` name in header | Q-019 Q-020 |
| `q-step` | 6, Motion | QuestionDock | `layout="one"` · badge "Question 2 of 4" · footer Back / Skip / Next · pick moves on (Next motion) | Q-028 Q-039 Q-040 Q-041 Q-042 Q-043 Q-049 Q-050 Q-055 Q-056 Q-058 Q-062 Q-063 Q-065 Q-066 Q-067 Q-068 Q-069 Q-072 Q-076 Q-077 Q-078 Q-212 Q-214 Q-215 Q-216 Q-243 Q-244 |
| `q-step-many` | 6 | QuestionDock | badge "Question 2 of 16" | Q-051 |
| `q-step-error` | 6 | QuestionDock | error under field | Q-070 Q-071 Q-107 Q-108 Q-112 Q-113 Q-114 Q-115 Q-116 Q-117 Q-118 Q-119 Q-120 Q-176 |
| `q-default` | 6 | QuestionDock | default picked, "Suggested by the agent" second line | Q-075 Q-103 Q-242 Q-246 |
| `q-review` | 6 | QuestionDock | review rows (label, value / Skipped), pencil on hover/focus · Send answers | Q-029 Q-064 Q-073 Q-079 Q-080 Q-081 Q-082 Q-083 Q-084 Q-085 Q-086 Q-087 Q-088b Q-206 Q-228 Q-245 |
| `q-all` | 6 | QuestionDock | `layout="all"` · chips per group · body scrolls | Q-030 Q-031 Q-032 Q-033 Q-034 Q-036 Q-037 Q-178 Q-179 Q-180 Q-181 Q-182 Q-183 Q-184 Q-185 Q-186 Q-187 Q-188 Q-189 Q-190 Q-191 Q-193 Q-194 Q-195 Q-196 Q-197 Q-198 Q-204 Q-217 Q-230 |
| `q-all-error` | 6 | QuestionDock | errors under each question; footer counts; Send focuses first | Q-199 Q-200 Q-201 Q-202 Q-203 Q-207 |
| `q-menu` | 6 | QuestionDock | `IconSegment` One at a time / All questions in header (`features.questionLayout` is part of the request; desktop only) | Q-031 Q-035 Q-038 Q-044 Q-218 |
| `q-sending` | 7 | QuestionDock | fallback busy | Q-088 Q-089 Q-096 Q-105 Q-177 |
| `q-send-error` | 7 | QuestionDock | `failure` banner, values kept, primary Try again | Q-007 Q-018 Q-092 Q-093 Q-094 Q-095 Q-097 Q-106 |
| `q-declining` | 7 | QuestionDock | fallback "Declining" in footer | Q-045 Q-046 Q-090 Q-091 |
| `k-enter` | 8 | SecretDock | title = secret name · body names `ENV_VAR` · masked `SecretField` with eye · `ScopeSegment` (default from agent visibility) · footer note · Save secret | K-005 K-020 K-025 K-026 K-032 K-033 K-034 K-035 K-036 K-037 K-054 K-063 K-088 K-090 S-021 |
| `k-long` | 8 | SecretDock | title truncates; env chip wraps | K-090 |
| `k-typed` | 8 | SecretDock | value typed; ⌘↵ saves | K-064 K-065 K-066 K-067 K-091 |
| `k-scope-menu` | 8 | SecretDock | `ScopeSegment` radio-group focus + tooltip | K-034 |
| `k-scope-project` | 8 | SecretDock | shared agent → default Project + body note | K-034 |
| `k-scope-member` | 8 | SecretDock | personal slot, no edit_secret → fixed "Only you" tag | K-034 |
| `k-shown` | 8 | SecretDock | eye toggled | K-063 |
| `k-checking` | 8, Motion | SecretDock | skeleton with exact geometry | K-021 K-029 K-030 K-053 |
| `k-saved` | 8, Motion | SecretDock | info `DockBanner` names the saved secret + Change value / Use another · primary Use secret | K-027 K-038 K-039 K-040 K-041 |
| `k-menu` | 8 | SecretDock | banner actions focus order | K-081 K-082 K-083 K-084 K-085 K-086 K-087 |
| `k-change` | 8 | SecretDock | field open + warning line "shared by every agent" | K-044 K-045 |
| `k-rejected` | 8 | SecretDock | error banner, Keep saved value ghost | K-046 K-047 |
| `k-rejected-json` | 8 | SecretDock | primary Change value → dialog | K-042 K-048 |
| `k-env` | 8 | SecretDock | env var field + error under it | K-055 K-056 K-057 K-058 K-059 K-060 K-061 K-062 K-074 K-080 |
| `k-missing` | 8 | SecretDock | warning banner "Someone deleted the saved secret…" | K-043 |
| `k-other-agent` | 8 | SecretDock | Builder: meta "for Bug Triager" | K-020 K-025 K-026 K-027 |
| `k-saving` | 9 | SecretDock | fallback busy Save | K-068 K-075 K-089 |
| `k-continuing` | 9 | SecretDock | fallback busy Use secret | K-089 |
| `k-declining` | 9 | SecretDock | fallback busy Skip | — |
| `gone-k` | 9 | DockStack | eager close | K-011 K-012 K-069 K-070 K-075 |
| `k-save-failed` | 9 | SecretDock | `failure` banner, value kept | K-071 |
| `k-conflict` | 9 | SecretDock | warning banner + Use the saved secret; primary Save under a new name | K-072 K-073 |
| `k-not-attached` | 9 | SecretDock | error banner, Try again attaches | K-076 K-077 K-078 K-079 |
| `k-unsaved-agent` | 9 | SecretDock | warning banner; primary "Save secret and changes" | K-052 K-128 |
| `k-readonly` | 9 | SecretDock | no edit_secret → lock line "Only project editors can add secrets…" + Skip only | K-049 K-050 K-051 |
| `k-readonly-ok` | 9 | SecretDock | attached, no edit_secret → lock note + Use secret | K-049 |
| `k-not-found` | 9 | SecretDock | `ended` after agent_not_found output | K-022 K-023 |
| `k-lost` | 9 | SecretDock | `ended={tag:"Added elsewhere"}` | K-036 |
| `k-unavailable` | 9 | SecretDock | error banner + Try again | K-024 K-031 |
| `k-malformed` | 9 | SecretDock | `ended`, title "Needs a secret" | K-028 |
| `phone:ap-single` | Phone | ApprovalDock | `approvals=[one]` · shell `phase="waiting"` · footer Deny (dismiss) / Approve (primary) | A-004 A-064 S-030 |
| `phone:ph-sheet` | Phone | DockShell | phone ··· → `BottomSheet` titled "<name> · <meta>", Always allow row | A-064 |
| `phone:ap-batch` | Phone | ApprovalDock | `approvals.length>1` · title "Approve N steps" · `DockRow` per step with ✕ ✓ (hover/focus; always on phone) · Deny all / Approve all | A-064 |
| `phone:ch-update` | Phone | ChangeDock | one `edit_agent_config` gate · title "Save N changes to <agent>" · `DockRow` (caret, label, summary) per change | A-144 |
| `phone:ch-sheet` | Phone | ChangeDock | full change in kit `Dialog` (phone: `BottomSheet`), risk `DockBanner tone="warning"`, Done | A-170 A-171 A-175 A-184 A-185 A-186 A-187 |
| `phone:child` | Phone | ApprovalDock | `asker={kind:"session", name, owner}` · title = session name, meta "Maya's session" · no Always allow · own dock per session (`features.childApprovals`) | A-064 |
| `phone:q-pick` | Phone | QuestionDock | one pick-one · `OptionRow`s (number, label, description) · header × skip (`DockShell headerEnd`) · click sends | Q-021 Q-233 Q-234 Q-237 Q-240 |
| `phone:q-step` | Phone | QuestionDock | `layout="one"` · badge "Question 2 of 4" · footer Back / Skip / Next · pick moves on (Next motion) | Q-239 |
| `phone:ph-sheet-q` | Phone | DockShell | sheet holds Skip / Skip question | Q-239 |
| `phone:q-all` | Phone | QuestionDock | `layout="all"` · chips per group · body scrolls | Q-238 |
| `phone:q-menu` | Phone | QuestionDock | `IconSegment` One at a time / All questions in header (`features.questionLayout` is part of the request; desktop only) | Q-241 |
| `phone:q-list` | Phone | QuestionDock | `ElicitationChips` duplicate warning | Q-235 |
| `phone:k-enter` | Phone | SecretDock | title = secret name · body names `ENV_VAR` · masked `SecretField` with eye · `ScopeSegment` (default from agent visibility) · footer note · Save secret | K-036 |
| `phone:ap-access-loading` | Phone | ApprovalDock | `access={kind:"checking"}` → buttons off + "Checking who can answer" (same footer height) | A-064 |
| `phone:k-saved` | Phone | SecretDock | info `DockBanner` names the saved secret + Change value / Use another · primary Use secret | K-036 |
| `phone:ph-sheet-k` | Phone | DockShell | sheet holds Change value / Use another | K-036 |
| `phone:k-conflict` | Phone | SecretDock | warning banner + Use the saved secret; primary Save under a new name | K-036 |
| `phone:k-modal` | Phone | AgentSecretAttachmentModal | Use another dialog; phone → bottom sheet | K-141 |
| `phone:n-ready` | Phone | ConnectionDock | app Mark + name · `ScopeSegment` (personal accounts on + edit_tools) · Skip / Connect <App> | UN-07 |
| `phone:n-connecting` | Phone | ConnectionDock | footer-start spinner line "Waiting for the sign-in window" + Open it again · Cancel | UN-07 |
| `phone:s-many` | Phone | DockStack | every entry behind is an edge (phone: 2) | S-051 UN-08 |
| `phone:ap-error` | Phone | ApprovalDock | `failure` from `useDockAnswer` → `DockBanner tone="error"` "Your answer did not go through…" | A-064 |
| `phone:s-tall` | Phone | DockShell | phone body cap 320px | S-028 |
| `phone:ap-no-composer` | Phone | host | no composer → last element pads safe area | S-028 |
| `phone:s-steer` | Phone | Composer + host | Send tooltip "Send and skip N requests in this chat"; discards this chat's docks only | S-032 |
| `mo-enter-0` | Motion | DockShell | open: ag-unfold (scaleY .8→1, fade) 200ms ease-out | — |
| `mo-enter-50` | Motion | DockShell | open midway | — |
| `mo-enter-100` | Motion | DockShell | open end | — |
| `mo-exit-50` | Motion | DockShell | close: scaleY→.8 + fade 120ms ease-in, then unmount | — |
| `mo-switch-50` | Motion | DockStack | bring forward: 120ms fade + 4px rise; edges 200ms | — |
| `mo-step-50` | Motion | QuestionDock | body 8px slide + fade 120ms | — |
| `q-step3` | Motion | QuestionDock | next step | — |
| `ph-sheet-k` | Motion | DockShell | sheet holds Change value / Use another | — |
| `ph-sheet` | Motion | DockShell | phone ··· → `BottomSheet` titled "<name> · <meta>", Always allow row | — |

## Coverage rows that are not a dock frame

| Bucket | Where | Coverage |
|---|---|---|
| spec:when-no-dock | Host gate: `getInteractionAvailability` — no dock while streaming or after Stop. | A-001 A-009 A-025 K-001 K-002 K-004 N-001 N-002 N-004 P-001 P-002 P-003 P-004 Q-001 Q-002 Q-004 Q-005 Q-006 Q-017 S-001 S-055 S-056 |
| spec:no-accounts-dock | Deleted: `PersonalAccountsCard`, `usePersonalSetupStep` and their wiring. No state. | P-006 P-007 P-008 P-009 P-010 P-011 P-012 P-013 P-014 P-015 P-016 P-017 P-018 P-019 P-021 P-022 P-030 P-031 P-032 P-033 P-034 P-035 P-036 P-037 P-038 P-039 P-040 P-041 P-042 P-043 P-044 P-045 P-046 P-047 P-048 P-049 P-050 P-051 P-052 P-053 P-054 P-055 P-056 P-057 P-058 P-059 P-060 P-061 P-062 P-063 P-064 P-065 P-066 P-067 P-075 S-011 S-024 |
| spec:new-secret | No dialog: "Use another › new" opens the right pane at Configuration › Secrets › New with the variable name filled in (`secretAttachView` `request` param). | K-109 K-117 K-118 K-119 K-120 K-121 K-122 K-125 K-126 K-127 K-131 K-132 K-133 K-134 K-135 K-136 P-068 P-069 P-070 P-071 P-072 P-073 P-074 P-076 |
| spec:sending | Composer: Send over docks (`s-steer`). | S-041 |
| k-modal | `AgentSecretAttachmentModal` (Use another). Phone: bottom sheet. | K-100 K-101 K-105 K-107 K-108 K-110 K-111 K-112 K-113 K-114 K-115 K-116 K-123 K-124 K-129 K-130 K-137 K-138 K-140 K-142 |
| k-modal-loading | `AgentSecretAttachmentModal` loading. | K-102 K-103 K-104 K-106 |
| k-modal-locked | `AgentSecretAttachmentModal` without edit_secret. | K-139 |
| motion:reduced | Every motion in `DockShell`/`DockStack` is off under prefers-reduced-motion; spinners stay. | S-049 |
| motion:leave | `DockShell` close: 120ms fold then unmount. | UA-11 |
| Transcript row | Outside the docks (composer or transcript board); unchanged here. | N-049 Q-024 Q-251 |
| not a dock (transcript board) | Outside the docks (composer or transcript board); unchanged here. | N-049 Q-024 Q-251 |
| Not reachable on /m | Outside the docks (composer or transcript board); unchanged here. | N-027 Q-022 |
| Not visible (list refresh) | Outside the docks (composer or transcript board); unchanged here. | A-115 |
| Not visible (revision reset) | Outside the docks (composer or transcript board); unchanged here. | P-020 |
| Credit strip: composer board | Outside the docks (composer or transcript board); unchanged here. | K-014 Q-023 S-044 |
| Queue edit: composer board | Outside the docks (composer or transcript board); unchanged here. | S-042 |
| Model strip: composer board | Outside the docks (composer or transcript board); unchanged here. | S-045 |
| Pending task error: transcript board | Outside the docks (composer or transcript board); unchanged here. | S-046 |
| Quick actions: composer board | Outside the docks (composer or transcript board); unchanged here. | S-047 |
| Jump to latest: transcript board | Outside the docks (composer or transcript board); unchanged here. | S-048 |
