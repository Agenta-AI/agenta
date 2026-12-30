# Design

Status: proposal, not built. The code facts were read on `release/v0.133.10` at `bfb7b42211`. Paths without a folder are under `api/oss/src/`. The Linear facts were read on 2026-12-27. The table of Linear facts names the source of each one and marks the facts that no Linear page confirms.

Terms used in this document:

- **connection**: one row in the channels connections table. Here it is one Linear app, set up in one Agenta project for one agent.
- **Linear app**: an OAuth application that a person creates in Linear's settings. It has a client ID, a client secret and a webhook signing secret.
- **app user**: the member that Linear shows for the app in a workspace. People mention it and delegate issues to it.
- **agent session**: Linear's record of one piece of work by an app user. Linear creates it when someone mentions the app user or delegates an issue to it.
- **activity**: one entry in an agent session. The agent creates `thought`, `action`, `elicitation`, `response` and `error` activities. A person's message is a `prompt` activity.
- **signal**: an extra mark on an activity, for example `stop` on a person's message or `select` on an agent's question.
- **client credentials token**: an access token that an app gets with its client ID and client secret, with no user and no browser step.
- **choice token**: Agenta's internal value of an approval answer, `<interaction UUID>:approve` or `<interaction UUID>:deny`. Linear never gets it.
- **turn**: the agent's work for one message. It can wait for an approval and then continue.
- **run**: one part of a turn with no wait inside it. A turn with no approval has one run. After an approval or another answer in Agenta, the turn continues with a new run. In the code, a `turn_id` and the events `on_turn_started` and `on_turn_ended` name one run. In the stop rules (D8), the start and the text of a turn are those of its current run.

## Context

### How channels work today

Each platform is one adapter behind `ChannelAdapterInterface` (`core/channels/adapters/interface.py`). The ingress has one route for each platform that sends events over HTTP. Each event route answers 202 (`apis/fastapi/channels/ingress.py:174-230`). The shared body `_ingest` finds the connection from the request, checks the signature with the secret of that connection, parses the event, stores it, enqueues it and answers.

The inbox stores each event once, by the unique constraint on project, connection and `external_id` (`dbs/postgres/channels/dbes.py:170`). A repeated delivery enqueues again, and the unique claim on thread and event (`dbes.py:202`) stops a second turn.

The dispatcher finds the space and the thread, checks who may message the agent, and starts the turn (`dispatch_event`, `tasks/asyncio/channels/inbox.py:633`). A message in a private space always starts a turn, and all its messages are one conversation (`_is_trigger` and `resolve_or_refuse`, `core/channels/service.py`). A message that arrives while a turn runs joins the queue of the session (`core/channels/queue.py`).

### What happens too late or in the wrong form for Linear

- **First sign of work.** Slack gets a reaction when the dispatcher claims the message, through `set_message_status(status="received")`. The call is written for Slack only (`inbox.py:799`), although Discord also implements the method (`core/channels/adapters/discord/adapter.py:436`). Other channels get their first sign when the runner reports that the turn started (`on_turn_started`, `tasks/asyncio/channels/outbox.py:208`), which can wait for a sandbox. A channel with the `native` indicator also gets a "Working on it" message after 30 seconds (`outbox.py:89`). In Linear that message would be a `response`, which ends the turn in Linear's view.
- **Progress.** On a channel that can edit a message, `_run_progress` (`outbox.py:537`) reads the turn's records every 2 seconds and edits the answer so far into one message. Linear activities cannot be edited.
- **Approvals.** The outbox sends a card and two buttons with choice tokens (`outbox.py:770`). After the answer, `dismiss_choices` edits the card.
- **Failure.** `render_no_answer` and `render_failed_start` (`core/channels/render/render.py`) are plain text parts. An adapter cannot tell them from an answer.
- **Stop.** `dispatch_stop` (`core/channels/commands.py:166`) sends the same cancel as the Stop button in Agenta. It names no turn, so it reaches only a turn that runs (`_resolve_target`, `core/sessions/commands/service.py:1482`). A turn that waits for an approval is not running, and the command has no effect on it. The Stop button names the turn, so it works there. No channel declares the `stop` command today, so nobody sees this gap. A turn that is cancelled before it wrote any text posts "The agent run failed and produced no answer." (`outbox.py:690-726`).
- **After an approval.** The continued run writes no new turn row, so the outbox gets no turn-start event (`services/runner/src/engines/sandbox_agent/run-turn.ts:833`). No channel shows an indicator for the new run.
- **New secrets.** A connection that was turned off because of a refused credential stays off after a user enters new valid secrets, because the edit keeps the stored `is_active` flag (`_layer_connection_edit`, `core/channels/service.py:3479`).
- **Tokens.** `TeamsAdapter` gets a client credentials token on demand, keeps it in memory, and asks for a new one near its expiry or after a 401 (`core/channels/adapters/teams/adapter.py`, `_access_token` and `_send`). No channel stores or renews a refresh token.

### Questions the agent asks

An agent on a channel asks a question in its final message, and the person answers with a new message. The form tool `request_input` is added by the playground (`sdks/python/agenta/sdk/agents/tools/resolver.py`, `RESERVED_CLIENT_TOOL_NAMES`), so a channel run has it only if the agent's own configuration lists it. No channel can show a form. `_render_pending_interaction` (`core/channels/render/render.py`) does not look at the kind of the question, so it shows the form as an approval, "Approval needed: Request input", with Approve and Deny. Neither answer contains a value for the form. This was read in the code, not run.

### Linear facts this design uses

Sources: [agents](https://linear.app/developers/agents), [agent interaction](https://linear.app/developers/agent-interaction), [signals](https://linear.app/developers/agent-signals), [OAuth](https://linear.app/developers/oauth-2-0-authentication), [webhooks](https://linear.app/developers/webhooks), the type file of `@linear/sdk` 104.3.0 (npm), and web search summaries of [app manifests](https://linear.app/developers/oauth-app-manifests), [best practices](https://linear.app/developers/agent-best-practices) and [rate limits](https://linear.app/developers/rate-limiting). The last three pages could not be read directly.

| Fact | Source |
| --- | --- |
| The webhook must be answered within 5 seconds. After `created`, the agent must send an activity or update its external URL within 10 seconds, or Linear marks the session unresponsive. | agent interaction |
| A delivery fails when the answer is not HTTP 200 or takes more than 5 seconds. Linear tries again after 1 minute, 1 hour and 6 hours, and can disable a webhook that keeps failing. An admin must then enable it by hand. The test confirmed the first retry after a 500, but it saw no retry in almost 12 minutes after a 202. | webhooks |
| `Linear-Signature` is the hex HMAC-SHA256 of the raw body with the webhook signing secret. The signed body has `webhookTimestamp`. | webhooks |
| An `AgentSessionEvent` has `action` (`created` or `prompted`), `organizationId`, `appUserId`, `oauthClientId`, `agentSession`, `agentActivity`, `promptContext`, `previousComments` and `guidance`. `promptContext` is only on `created`. | SDK types |
| `agentSession.creator` is the responsible person. It is the person who started the session, or the issue's assignee when an automation delegated the issue. It is empty when an agent started the session. | SDK types |
| `agentActivityCreate` takes `agentSessionId`, `content`, `ephemeral`, `signal`, `signalMetadata` and an optional `id` in UUID v4 format. A `body` holds up to 250,000 characters. | SDK types |
| Only `thought` and `action` can be `ephemeral`, which means that the next activity hides them. An `action` needs `action` and `parameter`. | agent interaction, SDK types |
| A `select` signal on an `elicitation` shows 1 to 100 options with a `value` and an optional `label`. The answer arrives as a normal `prompted` event. A person can also answer in free text. | signals, SDK types |
| `stop` arrives on a `prompted` event. The agent must stop and then send a `response` or an `error`. | signals |
| A session becomes `stale` after 30 minutes without an activity, and a new activity recovers it. The test did not show this after 31 minutes. | best practices, search summary |
| Client credentials tokens act as the app, last 30 days and have no refresh token. Tokens with the same scopes can coexist, up to 1,000. A request with other scopes revokes the app's tokens. The grant must be turned on for the app. | OAuth |
| A client credentials token reaches all public teams. An admin can change the team access on the app's page in Linear. | OAuth |
| With `actor=app` in the browser flow, a workspace admin must approve the install. The access token lasts 24 hours. Its refresh token lasts 30 days and changes at each use. | agents, OAuth |
| The "create app" form at `https://linear.app/settings/api/applications/new` reads a JSON manifest from the `manifest` URL parameter. The manifest has `display.description`, `display.iconUrl`, `developer.name`, `oauth.client_name`, `oauth.client_uri`, `oauth.redirect_uris`, `oauth.grant_types`, `webhook.url` and `webhook.resourceTypes`. | manifests, search summary |
| The app name has 2 to 80 characters. It cannot contain the letters "linear" in any case, also not inside a word such as "Linearity", and no `http://` or `https://`. The webhook URL must use HTTPS and a public host. | manifests, search summary. The SDK types repeat the name rule. |
| An app is private to its workspace by default. An app that other workspaces install goes through Linear's integration directory. | agents, manifests |
| An app user is not a billable user. | agents |
| Only a workspace admin can open the page where OAuth applications are created. On the Free plan every member is an admin. On Enterprise, workspace owners manage the approval of OAuth applications. | [API and webhooks](https://linear.app/docs/api-and-webhooks) and [members and roles](https://linear.app/docs/members-roles) in Linear's help |
| An app user can send 5,000 requests per hour. A request over the limit gets 429 with the code `RATELIMITED`. | rate limits, search summary |

**Results of the install test, part 1, on 2026-12-30.** A person created an app through the prefilled link in a real workspace. Task section 0 lists what is still open.

| Observed | Result |
| --- | --- |
| Token request right after the creation, with no browser install | 200, the four scopes, 2,591,999 seconds (30 days) |
| A second token request | It works, and the token from before still works after it. |
| The app user after that | `isMentionable`, `isAssignable` and `supportsAgentSessions` are true. The agent is in the mention menu and in the delegate menu. The app's page has no install button. |
| The client secret and the signing secret | Both can be read again on the app's page |
| A wrong client secret | 400 with the error `invalid_secret` |
| A selected option | The body holds the option's `value`, and Linear shows this value as the person's message. Free text arrives as the text. |
| Stop, during work and during a question | A prompt with `signal: stop` and the body "stop". Linear shows "Stop requested". The session is `stopping` until a `response`, which completes it. |
| An `action` after a `response` | The session is `active` again |
| A `thought` while an `elicitation` is open | The session is `active` and no longer `awaitingInput` |
| 15 seconds with no activity | The API shows `pending`, and the next `thought` makes the session `active` |
| 31 minutes with no activity | The API still shows `active`, not `stale` |
| The list of users | It holds members and app users. `app` marks the app users. |

**Results of part 2, on 2026-12-30.** A receiver recorded ten deliveries: six of `created` events (four mentions, one retry and one delegation) and four of `prompted` events (a selected option, typed text and two stops).

| Observed | Result |
| --- | --- |
| Signature | Correct on all ten, over the raw body |
| `oauthClientId` | The same as the client ID that the owner copies |
| Time from the start of the session to the delivery | 0.6 to 1.3 seconds |
| `agentActivity` on `created` | Present, with the content type `prompt`, an ID, `createdAt` and the user. `sentAt` is empty. |
| `agentSession.creator` | The person, for a mention and for a delegation |
| A mention | `commentId` and `comment` are present. The same comment is also in `previousComments`, and two times in `promptContext`: in the thread and in the request. |
| A delegation | `commentId`, `comment` and `previousComments` are empty. The request in `promptContext` is "Work on" and a link to the issue. An older comment on the issue is there as another thread. |
| Answer 500 | Linear tried again after 60 seconds. The body has the same session, activity and `createdAt`, and the header `Linear-Delivery` is the same. `webhookTimestamp` and the signature are new. |
| Answer 202 | No retry in almost 12 minutes. A later retry is not excluded. |
| `prompted` | `agentActivity` holds the ID, `createdAt`, the user, the text in `content.body` and the `signal`. There is no `promptContext`, `previousComments` or `guidance`. |
| A selected option and typed text | Both have the same form. `signal` is empty, and nothing names the question. |
| A stop | `signal` is `stop`, and the body is "stop" |
| `agentActivity.createdAt` | The same time that Linear's API gives for the activity. The delivery came about 0.9 seconds later. |
| `agentSession.status` on `prompted` | `pending` for an option and for typed text, although a question was open. `stopping` for a stop. |
| A second mention on the same issue | A new session. Its `promptContext` holds the comments of the first session as another thread: the questions, the answers and the final answers. It shows each option with its label and its value. |
| `guidance` | Empty on `created`, so its shape is not confirmed |
| The status of the delegated issue | The tester saw that Linear itself moved it to "In Progress" |

**Results of the last checks, on 2026-12-30.** The test app and the receiver are deleted.

| Case | Token request | A token from before |
| --- | --- | --- |
| Wrong client secret | 400 `invalid_secret` | Not checked |
| Client credentials turned off | 400 `unauthorized_client` | Still works |
| New client secret created | The old secret still gave a token soon after. How long it works is not known. | Still works |
| App deleted | 400 `invalid_client` | 401 with the code `AUTHENTICATION_ERROR` |

The prefilled form had no empty or wrong part, so the icon and the description work too.

## Goals / Non-Goals

**Goals:** Let a team mention an Agenta agent in Linear and delegate issues to it. Use the existing ingress, inbox, outbox, approvals, access lists and credential storage. Keep the other channels as they are, apart from the text after a stop (D8), an answer to a closed approval (D8), the new secrets form (D5), the text for a question that a chat cannot show (D10) and the approval that a typed answer counts for (D16). Mahmoud decided D1, D7, D9 and D11 on 2026-12-28. In each table of options, the bold option is the chosen one.

**Non-Goals:** No shared Linear app owned by Agenta. No files or images. No change of the issue's status, assignee or delegate. No Linear tools or Linear token for the agent. No history reads. No Linear plans, no links from the Linear session to Agenta, and no sessions that the agent starts. No form in Linear for `request_input`: the person gets a text that points to Agenta and to the agent's owner (D10).

## Decisions

### D1. One Linear app per agent (decided 2026-12-28)

| Option | Trade-off |
| --- | --- |
| **The user creates one Linear app per Agenta agent, through a prefilled link** | Each agent has its own name and icon in Linear. It works on every deployment, self-hosted included. The user copies three values, and needs the right to create apps in Linear. |
| One app that Agenta owns and every customer installs | Setup is a few clicks. Every agent has the same name, "Agenta", so people cannot choose between two agents in Linear. Linear must accept the app in its directory first. Self-hosted deployments cannot use it. Agenta must store and renew a token pair for each customer. |
| An app that Agenta owns creates one private app per agent through Linear's API | Few clicks and one name per agent. Linear marks the API call `oauthApplicationCreate` as alpha, and the calling app has the same directory and self-hosting limits. |

The first option is chosen. The adapter stays the same if the third option replaces the manual form later, because the result is still one private app per agent.

### D2. Agenta builds the prefilled link

`build_setup_document` returns the manifest as `format: "json"` with the prefilled address in `link`, as the Slack adapter does (`core/channels/adapters/slack/adapter.py:239`). The setup screen reads `link` for Linear. The manifest holds these values:

| Manifest field | Value |
| --- | --- |
| `schemaVersion` | `1.0.0`. [Linear's manifest schema](https://linear.app/.well-known/oauth-app-manifest.schema.json) requires it. |
| `oauth.client_name` | The agent's name, without each word that contains "linear" in any case and without URLs, cut to 80 characters. "Agenta agent" when fewer than 2 characters stay. |
| `display.description` | The agent's description on one line, cut to 1,000 characters. Not sent when it is empty. |
| `display.iconUrl` | One fixed public Agenta PNG. Agent icons are symbols that the frontend draws, not image files, so the user changes the icon in Linear's form if they want another one. |
| `developer.name` | "Agenta" |
| `oauth.client_uri` | `https://agenta.ai` |
| `oauth.redirect_uris` | `https://agenta.ai`. The test used this value. This design never sends a user to it. |
| `oauth.grant_types` | `authorization_code` (Linear requires it) and `client_credentials` |
| `webhook.url` | `{AGENTA_API_URL}/channels/linear/events/` |
| `webhook.resourceTypes` | `AgentSessionEvent` only |

Linear refuses a webhook address that is not public HTTPS. When `AGENTA_API_URL` does not start with `https://` or names a loopback host, the document has no `link`. The setup screen then hides the steps and the fields, and shows the approved text "Linear cannot reach this Agenta" with "Linear sends messages only to a public https address. This one is {address}. Ask the person who runs Agenta to set a public address, then try again." The screen reads `{address}` from `webhook.url` in `content`, without the path. Most users of this screen cannot change the setting, so the text does not name `AGENTA_API_URL`. The guide names it (task 4.5). Agenta cannot see every private address, so Linear's own form error covers the rest.

When the name in the manifest is not the agent's name, the screen shows it before the user opens the form. It reads the name from `oauth.client_name` in `content`.

### D3. Client credentials tokens, kept in memory

| Option | Trade-off |
| --- | --- |
| **Client credentials token, requested when needed and kept in the memory of the process** | The pattern of `TeamsAdapter`. No callback route, no stored token, no refresh, no lock between workers. The user must keep the client credentials option on in the form, and the link turns it on. Each process holds its own token, which Linear permits. |
| Browser install with a 24-hour token and a 30-day refresh token | An admin approves the install and chooses the teams on one Linear screen. Agenta needs a callback route, a state check, a stored token pair and a lock, because each refresh changes the refresh token. A connection that nobody uses for 30 days stops, unless a scheduled job refreshes it. |

The token request always sends the same scopes in the same order: `read,write,app:assignable,app:mentionable`. A request with other scopes would revoke the tokens of the other processes. A later change of this list is therefore a change for every connection at once.

The test showed that the token alone is enough: no admin must approve an install in the browser.

### D4. Setup fields, order and errors

| Order | Field | Label | Stored |
| --- | --- | --- | --- |
| 1 | `client_id` | Client ID | connection data |
| 2 | `client_secret` (secret) | Client secret | vault |
| 3 | `signing_secret` (secret) | Webhook signing secret | vault |

`verify_connection` asks Linear for a token and then runs one query for `viewer { id name }` and `organization { id name urlKey }`. It returns `linear_organization_id`, `linear_organization_name` (the workspace name), `linear_url_key`, `app_user_id`, `application_name` (the name of the agent in Linear) and `webhook_url`. The default name of a connection (`_fill_connection_name_and_slug`) reads the workspace name before `application_name`, and the settings screen shows both.

| Case | Message |
| --- | --- |
| Linear refuses the client ID or the client secret | "Linear rejected this client ID or client secret. Copy both again from the app's page in Linear." |
| Client credentials are off for the app | "Turn on client credentials for this app in Linear, then try again." |
| Linear refuses the agent scopes | "Linear did not let this app act as an agent. Ask a Linear admin to approve the app, then try again." |
| Linear does not answer, or any other error | "Could not check these values with Linear. Try again." |
| New credentials that belong to another Linear app or workspace than the stored connection | "This client secret belongs to another Linear app. Connect that app as a new connection." |
| The app is already connected to another project | The existing conflict message |

Linear shows both secrets again on the app's page, so "Copy both again" is correct. The adapter reads the `error` field of the token answer:

| `error` | Message |
| --- | --- |
| `invalid_secret`, `invalid_client` | "Linear rejected this client ID or client secret." and the rest of that text |
| `invalid_client`, only in the form for new secrets | "This app no longer exists in Linear. Connect a new app." |
| `unauthorized_client` | "Turn on client credentials for this app in Linear, then try again." |
| Any other value | "Could not check these values with Linear. Try again." |

In the form for new secrets, the client ID is fixed and it worked before, so `invalid_client` means that the app is gone. In the first setup, the cause can also be a client ID with a typing error, and nobody tested that error. So the first setup keeps the general text.

The error for refused scopes is not known, because the test did not see it. If Linear names the scopes, for example with the standard value `invalid_scope`, the text for the agent scopes applies.

Agenta checks the client ID and the client secret when the user selects "Connect Linear".

Linear has no call that checks the signing secret. A wrong one makes every event fail the signature check. So after each save of the secrets, the screen asks the user to mention the agent in Linear, and names the signing secret as the likely cause when no answer comes.

### D5. Connection states

The settings screen needs these states. Each one comes from data that exists today. The last column is the status value in the frontend (`ChannelStatus`).

| State | Known from | What the user can do | Status |
| --- | --- | --- | --- |
| Not connected | No connection | Start the setup | none |
| Agenta has no public address | The setup document has no `link` | Ask the person who runs Agenta to set a public address. Setup stops here. | none |
| Connecting | The create call runs | Wait | none |
| Setup check failed | An error of D4 | Correct the values and try again | none |
| Connected, nothing received yet | Active connection with no space | Mention the agent in Linear. Check the signing secret if nothing happens. | `connected` |
| Connected | Active connection with a space | Manage or disconnect | `connected` |
| Credentials refused | `flags.is_active` is false | Enter the new client secret. If the app was deleted in Linear, connect a new app. | `revoked` |
| Agent turned off | The agent binding is off | Turn it on, as on other channels | `connected` |

**New secrets.** Agenta checks a new client secret with Linear before it writes anything. The form is shared by all channels. When the credentials were refused, it requires the first secret, as today, and sends `flags.is_active: true` with it, so that the connection turns on again. This is new for every channel. In every other state it does not send the flag. One more rule is only for Linear: when the credentials were not refused, any one secret is enough. The vault keeps an omitted value (`_carry_over_saved_value`, `core/secrets/services.py:315`), but the form requires the first secret today (`ChannelManagePanel.tsx:486`). The other channels keep that rule, because `edit_connection` passes only the new secrets to `verify_connection`, and the Slack and WhatsApp adapters refuse a check without the first one. When only the signing secret is new, the adapter makes no call to Linear. The owner then does not need the client secret. The client ID cannot change: another client ID is another app with another app user, so it is a new connection.

**Can Agenta tell the problems apart?**

| Problem | Answer |
| --- | --- |
| The client secret is wrong | Yes. Linear refuses the token request with `invalid_secret`, at setup or at an update. After someone creates a new secret in Linear, existing tokens still work, so Agenta learns it only when it needs a new token. |
| The app was deleted in Linear | Yes, when Agenta requests a token: Linear answers `invalid_client`, and `invalid_secret` for a wrong secret. The approved design has one screen for both, and its text names both causes, so Agenta stores no cause. |
| Client credentials were turned off in Linear | Yes, when Agenta requests a token: `unauthorized_client`. An existing token still works, so Agenta can learn it up to 30 days later. It is the same state, "Credentials refused". When the owner enters the secret, the check names the real cause. |
| The connection expired | This cannot happen. Agenta gets a new token when it needs one, so there is no state for it. |
| The webhook signing secret is wrong | Not as a state. Agenta sees a request with a wrong signature, but anyone can send such a request to the public address. A request that nobody signed must not change what the owner sees. The hint after each save names this cause. |

No admin approval is necessary, so there is no state that waits for an admin.

The buttons that open Linear use `https://linear.app/<linear_url_key>`. The button for the teams opens `https://linear.app/settings/api`, where an admin finds the app. The exact page for the teams is not known.

### D6. One Linear agent session is one Agenta conversation

| Option | Trade-off |
| --- | --- |
| **The session is a private space, keyed by `linear_organization_id` and `agent_session_id`** | Core already treats a private space as one conversation in which every message starts a turn and a refused person gets a note. No core change. Agenta stores one space row per Linear session, as WhatsApp does per person. |
| The workspace is one group space, and the session is a thread | One space row. Every message must be marked as addressed. A refused person gets no note, because core sends none in a shared place without private messages, so Linear would show an unresponsive agent. |
| The Linear team is a space, and the session is a thread | Agenta could limit the agent to some teams. An issue that moves to another team would lose its conversation. A Linear admin can already limit the teams. |

The place rules ("direct messages", "only these channels") have no meaning in Linear, so the settings screen does not show them for a Linear connection. There are also no switches for mentions and delegated issues, as the [approved design](https://linear.app/agenta/document/design-add-an-agenta-agent-to-linear-a7caf23a2080) says. A second mention of the agent on the same issue can start a second session, which is a second conversation with no memory of the first one. The new `promptContext` carries the issue and its comments.

The capability declaration holds `channel`, the setup fields of D4 and these values. Fields that are not named keep their default.

| Field | Value | Reason |
| --- | --- | --- |
| `spaces.private` | true | One private space for each agent session |
| `conversation.units`, `conversation.default` | `thread` | Without it, core starts a new conversation for each message (`_channel_defaults`, `core/channels/service.py:3599`) |
| `identity.scope` | `workspace` | A Linear user ID belongs to one workspace |
| `identity.keys` | connection: `linear_organization_id`, `app_user_id`. Space and thread: `linear_organization_id`, `agent_session_id` | D12 and this decision |
| `rendering.controls` | `update: false`, `ephemeral: false`, `indicator: "message"`, `steps: true`, `progress_reopens: true`, `stop_shown: true` | D8, D9 and D10. In core, `ephemeral` means a message that one person sees. It is not Linear's ephemeral activity. |
| `rendering.buttons` | `supported: true`, `max: 2` | Without it, an approval becomes plain text |
| `rendering.text` | `markdown`, 40,000 characters | The highest limit that core accepts |
| `addressing.sigils.command`, `commands` | `!`, `stop` | D8 |
| `identity.stable` | true | The Linear user ID does not change |
| `people.directory` | true | D7 |

### D7. Who can start the agent (decided 2026-12-28)

| Option | Trade-off |
| --- | --- |
| **Everyone in the workspace, and the owner can limit it to chosen people** | The rule of the other channels ("Who can message it"). It works at once. Anyone in the workspace can use the agent's tools and spend its credits. |
| Nobody until the owner chooses people | The agent is limited from the first minute. Setup has one more step, and the first mention by a colleague is refused. |

The people list needs a way to find people, so the adapter lists the workspace's active human members (`people.directory`), which `read` permits. The check runs before each message and each approval answer, as today. A refused person gets the refusal text once per day in each Linear session. A second message on the same day gets no activity.

The sender is the Linear user ID. For `created` it is `agentSession.creator`, and for `prompted` it is `agentActivity.user`. When an automation delegates an issue, Linear names the assignee, so Agenta treats the assignee as the sender. A `created` event without a creator was started by another agent. Agenta ignores it, so two agents cannot start each other without end. Linear then shows that agent session as unresponsive.

The turn runs with the authority that channel turns have today: the connection's agent binding, with the linked Agenta user when there is one (`_installation_envelope`, `inbox.py:368`). The agent never receives the Linear token. It can read or change Linear only through a Linear tool that its owner added to it. From Linear it gets the text of the event: the issue, the comments and the workspace's guidance for agents.

### D8. The stop signal is the existing stop command

The adapter turns a `prompted` event with the `stop` signal into the text `!stop`, and declares the command sign `!` and the one command `stop`. The dispatcher then uses the durable cancel of the Stop button in Agenta, and Linear gets one last message, as described below.

The stop command needs three shared corrections, because no channel has used it yet:

1. **A turn that waits for a person.** The queue already knows when the last turn of a session waits for an approval or an answer (`_has_pending_interaction`, `core/sessions/inputs/service.py:235`). The stop command uses the same test. If the turn waits, the command names that turn, as the Stop button does. After 30 minutes without activity, the watchdog releases the lock through which the cancel finds that turn. `SessionCommandsService` then cancels the open questions of the turn directly (`cancel_session_pending`, `core/sessions/interactions/service.py:195`) and also ends the turn (`settle_execution_killed`, `core/sessions/commands/service.py:2143`). Without the second call, the chat in Agenta would keep new messages in the queue. If no turn waits, the command cancels the running turn.
2. **The old approval.** After a stop that worked, the thread forgets the approval. An answer that Agenta refuses because the approval is already closed is also forgotten and dropped. Today such an answer fails and is retried without a message to the person.
3. **A repeated event.** The cancel gets the time when the stop event was stored, and never reaches a turn that started later. The time is the same for a second delivery and for a retry after a failed write, so neither can stop a later run. The dispatcher marks the event as consumed after the cancel, so the agent does not read "!stop" as part of the next message.

A running turn that is cancelled before its current run wrote text now ends with "Stopped." in place of "The agent run failed and produced no answer." This is also correct for a turn that someone stops from Agenta, so the rule is the same on every channel. When the current run wrote text, that text is posted, as today. After a stop during an approval, "Stopping the current run." is the last message, except in Linear.

**The stop text in Linear (decided 2026-12-30).** Linear shows "Stop requested" by itself. So Agenta does not post "Stopping the current run." in Linear. The other channels keep this text. In Linear, exactly one last message follows a stop, because Linear waits for a `response`:

- When the stop cancels a running turn, the end of its run posts the text that this run wrote so far, or "Stopped." when there is none.
- When the stop cancels a turn that waits for an approval or an answer, or when no turn runs any more, the command posts "Stopped."

A new capability field, `rendering.controls.stop_shown`, says that the platform itself shows that a stop was requested. It is false by default, and only Linear sets it.

A message that waits in the queue does not run at the stop, as today. It stays there and runs after the next turn ends. Linear does not show the queue, so the guide says this.

### D9. What people see while the agent works (decided 2026-12-28)

| Option | Trade-off |
| --- | --- |
| Only "Thinking…" until the answer | The least work. People see nothing for minutes on a long task. After 30 minutes Linear marks the session stale. |
| **"Thinking…", then the name of each tool the agent uses** | People can follow the work, for example "Using: Search issues". It needs a small shared addition. Everyone who can see the issue sees which tools the agent has. |
| The name, input and result of each tool | The most detail. Inputs and results can hold customer data or file contents, and the Linear session is visible to everyone who can see the issue. |

How the second option works:

- A new capability field `rendering.controls.steps` says that a channel shows steps. It is false by default, and only Linear sets it.
- A new optional adapter method `post_step(connection, locator, label)` posts one step. The default does nothing.
- While the turn runs, a loop like `_run_progress` reads the turn's records every 2 seconds and posts each new tool call. It leaves out the housekeeping tools (`is_housekeeping_tool`).
- The Linear adapter sends an `action` with `action: "Using"` and `parameter: <label>`. It is not ephemeral, so the list stays in the session.
- The label is the tool name in words, "search_issues" to "Search issues". It uses the rule of the approval title (`approval_label` and the prefix rule in `render.py`), moved into one helper, so a step and an approval give a tool the same name. Some harnesses put a whole command in the name. The approval must show that command, because a person decides on it. A step shows "a tool", so a command or a path never reaches the list.

The list is a help, not a record, and these limits are accepted:

- A tool that starts in the last 2 seconds can be missing.
- Steps stop after 20 minutes, the limit of the loop that exists (`outbox.py:82`).
- Steps stop at the first approval, because the continued run has no turn-start event.

**No progress after an answer or during a question.** The test showed that an `action` after a `response` makes a finished session active again, and that a `thought` during a question ends the wait for the person. Progress means `post_received`, the turn-start indicator and each step. After an approval the turn continues with a new run, so its "Thinking…" is allowed. `on_turn_ended` stops the step loop only in its own worker (`stop_progress`, `outbox.py:651`), and the dispatcher that calls `post_received` is another process. A new capability field, `rendering.controls.progress_reopens`, says that a progress post changes the state of a finished or waiting session. It is false by default, and only Linear sets it. On such a channel, one Redis lock for each conversation (`utils/locking.py`) covers both sides:

- A progress post takes the lock and is dropped when it cannot. With the lock, it checks that its run has no answer, failure or question yet, and that no question is open. Then it posts, with a timeout that is shorter than the lock.
- An answer, a failure or a question waits for the lock and then posts. If Redis does not answer, it posts without the lock. A late step is then possible, but the answer is never lost.

### D10. How each message becomes an activity

| Agenta sends | Linear activity |
| --- | --- |
| The first activity (`post_received`) | `thought` "Thinking…", ephemeral |
| The turn-start indicator (`indicator: true`) | The same |
| A step | `action`, D9 |
| An answer or a notice | `response` |
| A part with `error: true`: a failed start, a run with no answer, or the last text of a failed run | `error` |
| An approval | `elicitation` with the `select` signal |

**First activity.** A new optional adapter method `post_received(connection, locator)` posts it. The interface default does nothing. The dispatcher calls it when it knows that the message does not wait in the queue, and before it starts the turn. So a message behind an open approval or a running turn gets no "Thinking…". The dispatcher calls it again after an approval answer that continues the turn, because the continued run has no indicator. An answer that continues nothing, for example a second "Approve", gets none. The call is made at most once for each message, also when the start of the turn is tried again.

The Linear adapter tries once with a timeout of 3 seconds and never fails the turn.

`set_message_status` is not used for this. It marks the person's own message, for example with a reaction, and an open call would leave a reaction on every Discord message. `signal_activity` is not used either. It is a typing signal that core repeats every few seconds, and each call would add an activity in Linear.

Linear declares the `message` indicator with `update: false`. The outbox then posts the indicator once, starts no edit loop, sends no 30-second notice, and posts the answer as a new activity. The code path exists (`outbox.py:1058-1110`). The second "Thinking…" also covers a message that waited in the queue.

**Errors.** `RenderPart` gets one new optional field, `error`, next to `indicator`. `render_no_answer` and `render_failed_start` set it. When a run fails after it wrote some text, the outbox posts that text as today and sets `error` on its last part. The bridge passes it on to the customer's endpoint, and the other adapters ignore it.

**Questions.** A question in the agent's final message is a `response`, and the person replies in the session. When the agent asks with a form (`request_input`), Linear cannot show the fields. When it waits for two approvals at once, a chat shows only the last one, and the turn does not continue after that answer. One rule covers both: if the turn waits for anything other than exactly one approval, the outbox posts "The agent needs an answer that this chat cannot show. Open the session in Agenta to answer, or ask the agent's owner." and no buttons. New messages wait in the queue until someone answers in Agenta or stops the turn. This replaces an approval card that cannot work, on every channel. The text names the owner, because a person without an Agenta account cannot open the session. The text has no Linear words, so it fits every channel. In the website chat, a visitor may know neither Agenta nor the owner. The failure messages there have the same limit today, so this change adds no second text.

**Approvals.** The `elicitation` body has the title, the sentence and the details of the call, with the same redaction as the other channels (`core/channels/render/approval.py`). The options are Approve and Deny, and each `value` is the same word, because Linear shows the value as the person's message. D16 says which approval an answer counts for. People approve in Linear, as the [approved design](https://linear.app/agenta/document/design-add-an-agenta-agent-to-linear-a7caf23a2080) says, and only people that "Who can message it" allows can do it. Free text that is not an answer joins the queue of the session, as on other channels, and the approval stays open. The person can still type "Approve" or "Deny".

**No activity IDs.** Linear accepts an ID for a new activity, but the outbox already claims each message before it posts it and never repeats a post with an unknown result. An ID would only help after a rare crash, so the adapter sends none.

**A notice during an open approval.** A refusal to another person, or the note about a file that the agent cannot read, is a `response`. It can end the wait in Linear, although the approval is still open in Agenta. A typed "Approve" still works. This limit is accepted, and task 5.1 checks it.

**API errors.** Linear can answer 200 with an `errors` list. The adapter turns the error into a status code that the shared rules understand (`core/channels/utils.py:224-254`): an authentication error is a 401, `RATELIMITED` is a 429, an input error is a 400, and an internal error is a 500. On a 401 the adapter asks for a new token once. The adapter raises `ChannelCredentialRevoked` when the token request gives `invalid_secret`, `invalid_client` or `unauthorized_client`, or when Linear refuses the new token too. A deleted app gives a 401 first and then `invalid_client`. Any other failure of the token request is not a refused credential, and the shared retry rules apply. The outbox then turns the connection off at the first indicator or answer. The first activity, notices and command replies only log the error, as today.

### D11. The issue's status does not change (decided 2026-12-28)

Linear advises agents to move a delegated issue to the first "started" status when they begin.

| Option | Trade-off |
| --- | --- |
| **Agenta does not change the issue** | No surprise on a board. In the test, Linear itself moved a delegated issue to "In Progress". Where Linear does not do this, the issue can stay in "Todo" while the agent works, although the session shows the work. An agent with a Linear tool can move the issue if its instructions say so. |
| Agenta moves a delegated issue to the first "started" status | The board is correct, as Linear advises. Agenta writes to the customer's issues, also when the person only asked a question by delegation. It needs two more calls and rules for teams with special workflows. |

### D12. One route, found by workspace and app user

`connection_locator` reads `organizationId` and `appUserId` from the body. Both are in every agent session event, and Agenta learns both during setup. The connection key is `linear_organization_id` and `app_user_id`. The test showed that `oauthClientId` is the client ID that the user copies. The key does not need it, because the workspace and the app user already name one connection.

The claim only selects the connection. The signature with that connection's signing secret decides. `verify_signature` then returns the `app_user_id`.

Agenta does not refuse old requests by `webhookTimestamp`. Linear advises a limit of one minute, which protects against a replay. In Agenta a replay has the same signed ID. The unique claims stop a second turn, and the consumed mark of D8 stops a second cancel. An approval can be answered only once. A retry has a new `webhookTimestamp`, so a limit would not refuse it. It would also add no protection that the unique IDs do not give, so there is none.

The route answers 200 with the shared body. The other routes keep 202. Linear's page asks for 200, and the test did not show that 202 is enough.

### D13. Names in each layer

| Name | Where | Meaning |
| --- | --- | --- |
| `client_id` | setup field, connection data | The OAuth client ID. |
| `client_secret` | setup field, vault | Used only to ask for tokens. The Teams field with the same role. |
| `signing_secret` | setup field, vault | Checks inbound requests. The Slack field with the same role. |
| `linear_organization_id` | connection, space and thread keys | Linear's ID of the workspace. Linear's API says `organization`, and its screens say "workspace". The prefix keeps it apart from the Agenta `organization_id`, which the same dispatcher uses. |
| `linear_organization_name` | connection data | The name of the workspace. It is not `team_name`, because a Linear team is a part of a workspace. |
| `linear_url_key` | connection data | The part of the workspace's address after `linear.app/`. |
| `application_name` | connection data | The name of the agent in Linear, for the title of the connection. The Discord field with the same role. |
| `webhook_url` | connection data | The address of the events route, as on other channels. |
| `app_user_id` | connection key | Linear's ID of the app user. |
| `agent_session_id` | space and thread keys, reply locator | Linear's ID of the agent session. It is never called `session_id`, which is an Agenta session. |
| `title` | locator, not a key | Issue identifier and title. It names the space in Agenta. |
| `steps` | `rendering.controls` | The channel shows tool steps. |
| `progress_reopens` | `rendering.controls` | A progress post changes the state of a finished or waiting session. |
| `stop_shown` | `rendering.controls` | The platform itself shows that a stop was requested. |
| `post_received`, `post_step` | adapter interface | The first activity and one tool step. Both are optional. |
| `display_content` | `ChannelInboxEventProcessed` | What the chat in Agenta shows for a message, where the platform wrote the text for the agent. The field of the turn with the same role. |
| `error` | `RenderPart` | The part tells the person that the run failed. |
| `shown_at` | `ChannelPendingChoice` | When the platform accepted the approval message. `posted_at` is earlier. |
| `written_at` | `ChannelInboxEvent`, computed | When the person wrote the message, at the latest. |
| `quoted_ref` | `ChannelInboxEventProcessed` | The message that a reply quotes, where the platform names it. |

### D14. Disconnect

Disconnect archives the connection, as on every channel, and the token in memory is not used again. Agenta cannot delete the user's app, so the adapter returns this notice: "Disconnected. The agent still appears in Linear until an admin deletes its app in Linear's settings." Until then, a mention in Linear gets no answer. The archive response carries the notice today, but the settings screen does not show it. The Linear screen must.

Linear can disable the webhook of an app that Agenta refuses for some time. The guide tells the user to check the webhook in Linear if they connect the same app again.

When an admin deletes the app in Linear first, Agenta learns it at the next token or API call. The connection shows as connected until then. No event can arrive in that time, so nobody waits for an answer.

### D15. A link for a Linear admin

Linear's help says that only an admin can create an app. An owner of the Agenta agent who is not a Linear admin sends the prefilled link of D2 to an admin. The link opens a page of Linear, needs no Agenta account and does not expire in Agenta.

It contains the agent's name, its description and the public webhook address. It contains no secret and no ID of the Agenta project. The admin creates the app and gives the three values back to the owner through a safe tool, such as a password manager. One request to the admin is enough, because the app needs no install.

| Option for the three values | Trade-off |
| --- | --- |
| **The admin gives them to the owner** | No new page. Two people handle the secrets, and Agenta cannot protect the way they send them. |
| An Agenta page where an admin without an account enters them | The secrets go directly to Agenta. The link gives a stranger the right to write credentials into a project, so it needs a token, an expiry, one use and an audit. |

The setup is the variant without an approval of the [approved design](https://linear.app/agenta/document/design-add-an-agenta-agent-to-linear-a7caf23a2080): two steps, and the button "Connect Linear". There is no install link, no "Check approval" and no state "Not installed yet".

### D16. Which approval an answer counts for (decided 2026-12-30)

Linear shows the value of the selected option as the person's message. The value is therefore the label, "Approve" or "Deny", and not the choice token. The answer then names no approval. A selected option and typed text also arrive in the same form, so Agenta cannot tell them apart.

The same is true for typed text on the other channels: `resolve_pending_choice` accepts a label without case, or the number of the option, and uses the approval that is open when the event is processed. So the rule is shared. It ships in its own pull request, separate from Linear, and Linear adds nothing to it. Mahmoud decided that typed answers stay possible in every channel, with this rule. The limit below is accepted.

The rule covers only approvals, and only answers that name none: a label or a number. An answer with a choice token, such as a click in Slack, keeps its exact match. A label or a number counts only when all of this is true:

1. **Written later than the approval was shown.** The time of the answer is `written_at`, the earlier of the platform's time (`sent_at`) and the time when Agenta stored the event. Where the platform gives no time, `sent_at` is the time of arrival. The time of the approval is `shown_at`, a new field of `ChannelPendingChoice`. The database clock sets it when the platform has accepted the approval message. The same time is not later, and a missing time does not count.
2. **No other agent waits.** No other agent has an open question in the same place, and this did not change since the person wrote. The same place is the same direct chat or the same thread, also through another connection of the project. Otherwise the text does not say whom it answers. Buttons still work.
3. **No reply to another message.** Where the platform says which message a reply quotes, it must be the open approval. In a Slack direct chat, a message in a thread is a reply to the message that the thread hangs under. Agenta posts approvals there at the top level, and an answer at the top level is no reply. In a Slack channel, each thread is its own conversation, so this does not apply.
4. **No later approval next to it.** No other conversation in the same place showed an approval after the open one that Agenta still stores. This includes a conversation that was closed with `!new` and whose run asks later. Otherwise the person can mean the one that they saw last. An approval that was answered in the chat is no longer stored. One that was answered in Agenta, or whose session was deleted, still is. An earlier approval of a closed conversation does not count here, so answers after `!new` still work. When the platform gave no clear answer to the send of the later approval, it still counts, because it can be in the chat. One short case is left: the open approval is shown while the send of the other one is still in progress and then ends with no clear answer. It belongs to the limit below.

**A repeated event**, from a second delivery or a retry, is safe because of point 1. A newer approval is always accepted after the event was stored, so the event is too old for it. The event is marked as consumed before Agenta sends the answer on. A repeated event can still answer the same open approval, if the first try failed before that. In every other case it does nothing, and it never starts a turn.

`shown_at` is not `posted_at`, which is set before the post. Until the post is accepted, a label or a number does not count.

**An answer that does not count** is dropped: the event is consumed, nothing is posted, and the agent does not get the text. The approval stays open, so the person can answer it. A message from Agenta would hide it: in Linear, a `response` ends the wait.

**Other text** joins the queue, and the approval stays open. When the thread holds no approval, "Approve" is a normal message to the agent. It cannot approve a tool call. When the approval was already closed, for example in Agenta, the first "Approve" is dropped and the thread forgets the approval (D8).

**In Linear,** `sent_at` is `agentActivity.createdAt`, which the test confirmed on the `prompted` events. An agent session belongs to one agent and Linear names no quoted message, so points 2 to 4 never apply there. The open approval that Agenta stored decides, never `agentSession.status`, which was `pending` while a question was open.

**The limit of typed answers (decided by Mahmoud on 2026-12-30).** A typed answer does not name its approval. Agenta takes it for the one open approval that it finds. If the person means something else, for example a colleague, another agent's question or an earlier approval, the open approval is answered. A button always names its approval, so this limit does not apply to it. The buttons of a conversation that was closed with `!new` do not work, as before.

Known examples of the limit. "Reproduced in a test" means a one-time test during the review, which is not in the repository.

- **A message to a colleague.** A person writes "approve" to a colleague in a group thread while an approval is open there. Reproduced in a test.
- **Topics in a Telegram group.** Agenta treats the group as one conversation, so "approve" in one topic can answer an approval in another topic. Reproduced in a test with an invented message.
- **A normal question of another agent.** The person types "1" to answer it, and the open approval of the first agent is answered. A question from a conversation that was closed with `!new` has the same effect. Reproduced in a test.
- **A second "Approve" just after the next approval appeared.** Reproduced in a test. In Linear this can happen too.
- **A reply on a bridge.** The bridge contract has no field for the quoted message, so a reply to an old approval can answer the open one. Reproduced in a test with an invented message.
- **A bridge that sends no readable `time` and also delivers late.** Agenta then uses the time when it stored the message, so an old answer can answer a newer approval. A bridge should always send `time`. Reproduced in a test with an invented message.
- **The order in Slack after `!new`.** When two runs start and ask in a different order, the last approval in the chat is not the newest one. Read from the code only.
- **Quotes in Teams chats, and a Slack channel that two workspaces share** when both have an app in the same project. Read from the code only.

A typed answer can also be lost. The person sees no message, the approval stays open, and nothing is approved. A button or Agenta still answers it.

- **A very quick answer.** Some platforms give the time in whole seconds, so an answer in the first moments can look older than the approval. In a calculation for platform calls of up to 1 second, an answer that was sent 2 seconds or more after the request always counted. Linear gives milliseconds.
- **Another agent that no longer waits.** Its approval was answered in Agenta, its session was deleted, or its app was removed or switched off. Agenta still stores the approval, so it blocks typed answers until that agent asks again or its conversation is closed. This cannot happen in Linear.
- **After `!use`.** An approval that was answered in the chat can still block typed answers in the other conversation of the same agent. This cannot happen in Linear.
- **An approval with no stored time.** It was open during the update, or the platform call timed out.
- **A WhatsApp approval that is held** because the reply window is closed. The customer never saw it, and Agenta sends it only when a turn starts or ends. It needs an answer in Agenta.
- **A clock that is behind.** This is the clock of a bridge, or our own server's clock on a channel that gives no time.
- **A reply to the first part of a long approval.** Agenta stores only the ID of the last part.

## Risks / Trade-offs

- **Secrets travel between two people when the owner is not a Linear admin.** D15 lists the choice. The guide tells them to use a password manager.
- **The 10 second limit depends on the queue.** The first activity needs the queue, the routing and at most one token request. If the inbox queue is slow, Linear shows the agent as unresponsive, and the first activity recovers the session. Task 3.4 measures the time.
- **A wrong signing secret is silent.** Linear has no check for it. The "nothing received yet" state names the cause.
- **Steps show tool names to everyone who can see the issue.** D9 lists the choice. Inputs and results never go out.
- **The chat in Agenta shows less than the agent received.** For a `created` event it shows the issue's title and the person's words, and the session takes its name from them. The agent gets the full `promptContext`, which Linear writes with markup. This changed after the live check: the session list showed that markup as the name.
- **Text in an issue can try to instruct the agent.** This is the same as in every channel. The approval rules and the agent's own tool list are the limits.
- **A cancelled turn says "Stopped." on every channel.** This replaces a wrong failure text.
- **An open approval stays in Linear when someone answers it in Agenta.** Linear activities cannot be edited. A later answer in Linear is dropped (D8, D16).

## Migration

None. Existing connections have no new required data. An approval that is open during the update has no `shown_at`, so a label or a number cannot answer it. A click with a token still works, and people can answer it in Agenta. The same is true if Agenta stops between the post of an approval and the write of its time. To roll back, remove the adapter from the registry: Linear then gets a 404, and the stored connections stay.
