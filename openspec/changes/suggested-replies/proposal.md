# Proposal

## Why

At the end of a turn, agents often offer the person a choice ("Open the daily agent now?") and list the answers as lettered options in text. The person must type the answer. The only structured tool, `request_input`, parks the run until the person answers, so it is wrong for an optional next step. Agents need a way to offer one-tap replies that never block the run.

## What Changes

- Add an Agenta tool, `suggest_replies`, that takes 1 to 3 short replies. It returns at once with the validated replies, so the turn ends as usual.
- In the app, draw the replies of the last turn as a quiet card under the agent's answer. A tap sends the reply as a normal user message (a new turn). A dismiss control hides the card and sends nothing. The person can also ignore the card and type.
- Offer the tool only in sessions a person reads in the app. Sessions from channels, triggers, other sessions and API keys never get it.
- Never ask for approval for this tool. An author can still switch it off per agent, or deny it.
- Treat the call as housekeeping everywhere a final answer is picked (activity fold, channel reply, child-session result, one-shot run result), so a line written after the call never replaces the answer.
- New agents get the tool by default.

The card carries the replies only. The question stays in the agent's answer text, so surfaces with no card lose nothing.

## Capabilities

### New Capabilities

- `agent-suggested-replies`: optional one-tap replies an agent offers at the end of a turn, how the app shows them, where the tool is offered, and how it stays out of final answers.

### Modified Capabilities

None.

## Impact

- SDK: platform op catalog, Agenta tools defaults, platform tool permissions, session facts read, run handler tool filtering, final-answer fold.
- API: one platform tool handler; channel final-answer rendering uses the shared housekeeping list.
- Web: `@agenta/chat` (selector, card, activity fold), `@agenta/entities` (defaults copy), `@agenta/entity-ui` (Agenta tools settings row), `@agenta/i18n` (strings), `web/mobile` (turn row).
- No runner change, no new route, no database migration, no new wire field.
