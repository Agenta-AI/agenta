# Proposal

## Why

Many software teams plan their work in Linear. Linear lets an app act as an agent: people mention it in a comment or delegate an issue to it, and Linear shows its work in an agent session. An Agenta agent can answer in Slack, Telegram, WhatsApp, Discord and Microsoft Teams today (`api/entrypoints/channel_adapters.py`), but a team cannot add it to Linear.

Linear sends each event as an HTTP POST to one URL. The channels ingress already works this way: it checks the request, stores the event, enqueues a turn and answers at once (`_ingest`, `api/oss/src/apis/fastapi/channels/ingress.py`). So Linear needs a new adapter and a new route, and no new long-running process.

Status: proposal, not built. The product questions D1, D7, D9 and D11 in `design.md` are decided. The design of the screens (AGE-4665) is approved: the setup is one page, an owner who is not a Linear admin gets a link for the admin, there are no switches for mentions and delegated issues, and people approve tools in Linear. A test with a real Linear app is complete: the three values are enough, and no admin must approve an install. Section 0 of `tasks.md` has the results and lists what nobody tested. A table there gives the order of the build.

## What Changes

- Add Linear as a Channels platform. A connection is one Linear app that the user creates in their own Linear workspace for one Agenta agent, so the agent has its own name and icon in Linear.
- Setup on the agent page in /m. A link opens Linear's "create app" form with the name, description, webhook address and options already filled in. A Linear admin creates the app, and the user copies three values into Agenta: the client ID, the client secret and the webhook signing secret. Agenta checks the first two with Linear before it stores anything.
- A new route `POST /channels/linear/events/` for every Linear app. It checks the signature of each request and answers 200, because Linear treats every other status as a failed delivery.
- Each Linear agent session is one Agenta conversation. A mention or a delegation starts it, and each later message in the session continues it.
- The agent shows a "Thinking…" activity just before Agenta starts the turn, so that Linear gets a first activity within its 10 second limit.
- While the agent works, the Linear session lists the name of each tool that it uses. It never lists the tool's input or output.
- Tool approvals show as a question with Approve and Deny. The Stop control in Linear stops the run, also while it waits for an approval. A failed run shows as an error.
- Agenta asks Linear for an app access token when it needs one and keeps it in memory. It stores no access token and renews nothing.
- A typed "Approve" or "1" counts only for an approval that was shown before the person wrote it, and only when no other stored approval in the same place could be meant. `design.md` (D16) names the accepted limit of typed answers. This closes a gap on every channel: today a late or repeated answer can approve a newer request. This fix ships in its own pull request, separate from Linear.
- The other channels change too: Slack, Telegram, WhatsApp, Discord, Teams, the website chat, the bridge and the channel API. When the agent asks with a form, or waits for two approvals at once, they show one text in place of an approval card that cannot work: "The agent needs an answer that this chat cannot show. Open the session in Agenta to answer, or ask the agent's owner." A turn that someone stops before it wrote text ends with "Stopped." in place of a failure message.

## Capabilities

### New Capabilities

- `linear-connection`: the prefilled app link, the three setup fields, the check with Linear and its error messages, the connection states, the access token, a refused credential and disconnect.
- `linear-conversation`: the signature check, duplicates, how Linear sessions map to conversations, the text the agent receives, the stop signal, who can start the agent, and ignored events.
- `linear-delivery`: the first activity, answers, errors, approvals and the mapping of Linear's API errors.
- `channel-progress`: shared parts for a channel that shows progress: a first post before the turn starts, tool steps, no progress after an answer or during a question, the error mark on failure messages, and a text when the agent asks something that a chat cannot show.
- `channel-approval-answers`: which approval a typed answer counts for, on every channel.
- `channel-stop`: what the stop command does in a chat. No channel offers this command today, so Linear is the first one to use it.

### Modified Capabilities

None of the capabilities in `openspec/specs/` changes. `channel-progress`, `channel-approval-answers` and `channel-stop` list the shared code that changes and what stays the same for the other channels.

## Impact

Backend: a new `linear` adapter under `api/oss/src/core/channels/adapters/linear/`, its registry entry, the ingress route, four public endpoint entries in `api/oss/src/middlewares/auth.py`, and the secret kind `ChannelSecretKind.LINEAR`. The vault fields `client_secret` and `signing_secret` exist already. The inbox dispatcher and the sessions outbox change as `channel-progress`, `channel-approval-answers` and `channel-stop` describe.

Frontend: Linear as a sixth platform in `@agenta/settings-ui`, its setup flow and its manage view. New credentials also turn a refused connection on again, for every channel. The design issue AGE-4665 owns the screens. This change owns the fields, their order, the error cases and the states. Docs: a "Connect Linear" guide under `docs/docs/guides/`.

No database migration, no new environment variable and no change to Helm, docker-compose or Railway.

Not in this change: a Linear app that Agenta owns and shares between customers, files and images, a change of the issue's status or assignee, Linear tools for the agent, reads of Linear history, plans, and sessions that the agent starts by itself.
