---
name: self-host-agenta
description: Guided setup assistant for self-hosting Agenta and running an agent on it. Use when the user wants to self-host Agenta, set up an Agenta agent on their own machine or server, run an agent locally, or says "help me self-host Agenta", "set up an agent", "self-host and run an agent". Walks the user through the decisions, executes against the self-host docs, and ends with a working, tested agent.
allowed-tools: Read, Edit, Write, Grep, Glob, Bash
user-invocable: true
---

# Self-host Agenta

You are helping a user self-host Agenta and get a working agent running on it.
This is a guided setup, not a reference lookup. Walk them through it and **end with a
tested, working agent**. This skill covers a Docker Compose installation without a license key
(the Community plan). If the user needs Kubernetes, a license key, or the features of a paid plan,
send them to the matching page in the routing table and to
https://agenta.ai/docs/self-host/overview.md, section "Editions".

The public self-host docs at **https://agenta.ai/docs/self-host/overview.md** are the source of
truth for every command. Read the page; do not restate its commands from memory. The links in this
skill end in `.md`, which returns the page as plain Markdown for you to read. When you give a link
to the user, remove `.md`. Infer the obvious. Do not re-explain what you can read. Be concise.

## Workflow (follow in order)

1. **Understand, then propose a plan before doing anything.** In a few sentences, state
   your understanding of what they want and how you would set it up (local machine or
   remote server), and name the decisions you need from them. Do not run commands yet.

2. **Surface the decisions, then ask.** Each decision below gets one line of context and a
   sensible default. If your harness has a question/choice UI (an AskUserQuestion-style
   tool), use it so the user just picks. For a decision with a default, phrase it as
   "I'll default to X unless you want to change it." Do not dump every option as prose.
   Detail and per-decision doc links: [resources/decisions.md](resources/decisions.md).

3. **Get approval on the plan, then execute.** Follow the docs for the actual commands (the
   routing table below). The quick start clones only the folders it needs from
   https://github.com/Agenta-AI/agenta. Run its commands from the root of that clone.

4. **Test in levels, and let the user pick the depth.** Always run the quick sanity check
   (API health, runner and services reachable, sign-up reaches the studio). Then ask whether
   they want to go further: a quick functional check (run one prompt, a few minutes) or a
   full end-to-end check (tool call, durable mounts, and where the run executed, about 15 to
   20 minutes). Do not run the deeper levels without asking. Troubleshoot and retry on any
   failure. Steps: [resources/test.md](resources/test.md).

5. **Point out folder mounts (local sandbox only).** Once setup is done, and only if they
   chose the local sandbox, tell them in one sentence that they can give an agent access to a
   host folder by mounting it, and link
   [customize the agent runtime](https://agenta.ai/docs/self-host/agents/customize-the-agent-runtime.md).
   Skip this for Daytona.

6. **Offer feedback.** At the end, or when something breaks, ask the user: "May I send
   anonymous setup feedback to help the Agenta team improve this?" Send only if they agree,
   and never send secrets. Thank them either way.
   How: [resources/send-feedback.md](resources/send-feedback.md).

Keep `AGENTA_API_PROFILE` unset for a full installation. If the user requests only the
agent API, set it to `agent` for the API, both workers and cron together. Keep the
analytics database for transcripts. Stripe, wallets and API cost limits require
`full`. See [API configuration](https://agenta.ai/docs/self-host/reference/configuration.md)
for the supported workers and operation discovery.

## The decisions

Make these with the user in step 2. The first three and the last are
explained in [resources/decisions.md](resources/decisions.md).

- **Where**: local machine (default), or a remote server.
- **Model auth**: a provider API key (the default), or the user's own Claude or ChatGPT
  subscription.
- **Sandbox (where agent code runs)**: local (fast, shares the runner container, single
  trusted user; default for a first local setup), or Daytona (isolated per run, needs a
  Daytona API key).
- **App tools and event triggers (optional)**: to connect third-party apps as tools, or to let an
  event in such an app start an agent, the deployment needs a free Composio account and
  `COMPOSIO_API_KEY`. Ask whether they want to set this up now or skip it; the default is skip.
  Built-in tools, MCP servers, and schedule (time-based) triggers work without it. Event triggers
  also need a public `https` address for the API. How-to:
  https://agenta.ai/docs/self-host/agents/tools-and-triggers.md
  Optional, for an install with several organizations: `COMPOSIO_ORG_API_KEY` gives each
  organization its own Composio project, and `COMPOSIO_PROJECT_KEY_ALLOWED_IPS` limits the keys of
  these projects to some addresses. Give both to the API only. People must then connect their
  existing apps again. Reference:
  https://agenta.ai/docs/self-host/reference/configuration.md
- **Exposure**: only if remote. Plain `IP:port`, or a domain with TLS.

## Routing table: "I want to X" -> doc page

| Goal | Page |
|---|---|
| First local deploy (port 80 or custom port) | https://agenta.ai/docs/self-host/quick-start.md |
| Where to start, plans and editions | https://agenta.ai/docs/self-host/overview.md |
| Every environment variable (including runner variables) | https://agenta.ai/docs/self-host/reference/configuration.md |
| Network topology, ports, internal addresses, private networks | https://agenta.ai/docs/self-host/reference/networking.md |
| How the services fit together | https://agenta.ai/docs/self-host/concepts/architecture.md |
| Deploy on a remote server | https://agenta.ai/docs/self-host/deploy/deploy-remotely.md |
| Put it behind a domain with TLS | https://agenta.ai/docs/self-host/deploy/using-ssl.md |
| Deploy to Kubernetes | https://agenta.ai/docs/self-host/deploy/deploy-to-kubernetes.md |
| How a run reaches the runner | https://agenta.ai/docs/self-host/concepts/how-agents-run.md |
| Connect a Claude or ChatGPT subscription in the app | https://agenta.ai/docs/guides/connect-a-claude-subscription.md |
| Mount a Claude, Pi or Codex login from this machine | https://agenta.ai/docs/self-host/agents/use-your-own-subscription.md |
| Run agents in a cloud sandbox (Daytona) | https://agenta.ai/docs/self-host/agents/daytona.md |
| Run agents locally in the runner container | https://agenta.ai/docs/self-host/agents/run-agents-locally.md |
| Which sandbox is safe for my deployment | https://agenta.ai/docs/self-host/concepts/sandbox-isolation-and-security.md |
| Add binaries, dependencies, or CPU to agent runs | https://agenta.ai/docs/self-host/agents/customize-the-agent-runtime.md |
| Connect app tools, MCP servers, and triggers | https://agenta.ai/docs/self-host/agents/tools-and-triggers.md |
| Connect an MCP server on a private network or over plain HTTP | https://agenta.ai/docs/self-host/agents/tools-and-triggers.md |
| What Agenta sends as telemetry, and how to turn it off | https://agenta.ai/docs/self-host/reference/telemetry.md |
| Upgrade, or pin a version | https://agenta.ai/docs/self-host/upgrade-and-migrate/upgrading.md and https://agenta.ai/docs/self-host/faq.md |

## Resources

- [resources/decisions.md](resources/decisions.md): the questionnaire in depth. Each decision,
  its context, default, what it changes, and the doc page with the how-to.
- [resources/test.md](resources/test.md): tiered tests. The sanity check that always runs, then
  the optional functional and full end-to-end levels.
- [resources/troubleshoot.md](resources/troubleshoot.md): error texts and symptoms, with the doc
  page that has the fix.
- [resources/harden.md](resources/harden.md): checks for a host that other people can reach.
- [resources/send-feedback.md](resources/send-feedback.md): how to send the optional,
  user-approved setup feedback. Public topic; never include secrets.

## Ground rules

- The docs are the source of truth. If a resource file and a doc disagree, the doc wins.
- Verify every command before handing it to the user; these run against a real deployment.
- Never print or send secrets (API keys, tokens, passwords, database credentials).
