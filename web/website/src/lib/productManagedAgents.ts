// Content of the Managed AI agents product page (/product/managed-ai-agents).

export const START_FREE = "https://cloud.agenta.ai/";
export const AGENT_DOCS = "https://docs.agenta.ai/";

/* ── hero diagram ─────────────────────────────────────────────── */

/** A logo drawn by product/Mark.astro. */
export type MarkName =
  | "agenta"
  | "slack"
  | "telegram"
  | "whatsapp"
  | "teams"
  | "discord"
  | "claude"
  | "chatgpt"
  | "ollama"
  | "pi"
  | "github"
  | "notion"
  | "hubspot"
  | "calendar";

export type Chip = { label: string; mark?: MarkName; on?: boolean };

/** What the inspector shows on the right for the selected node. */
export type NodeConfig =
  | { kind: "kv"; rows: [string, string][]; tag?: string }
  | { kind: "timeline"; rows: [string, string][] }
  | {
      kind: "flow";
      steps: { title: string; sub?: string }[];
      via?: string;
      tag?: string;
    }
  | { kind: "tree"; lead: string; subs: string[] }
  | { kind: "approve"; text: string }
  | { kind: "chips"; chips: Chip[] }
  | {
      kind: "options";
      options: { label: string; sub: string; mark: MarkName; on?: boolean }[];
    }
  | { kind: "seg"; options: string[]; on: number };

export type Layer = "runtime" | "agent";

export interface DiagramNode {
  id: string;
  label: string;
  layer: Layer;
  icon: string;
  /** One sentence from the page copy about this part; `code` spans in backticks. */
  line: string;
  config: NodeConfig;
  link?: { label: string; href: string };
}

export const LAYER_LABELS: Record<Layer, string> = {
  runtime: "Managed runtime",
  agent: "Your agent (open building blocks)",
};

/** The outer ring: ten parts of the managed runtime. */
export const RUNTIME_NODES: DiagramNode[] = [
  {
    id: "channels",
    label: "Channels (7)",
    layer: "runtime",
    icon: "channels",
    line: "Publish the same agent to the Agenta workspace, Slack, Telegram, WhatsApp, Microsoft Teams, Discord, or a website embed.",
    config: {
      kind: "chips",
      chips: [
        { label: "Agenta workspace", mark: "agenta" },
        { label: "Slack", mark: "slack" },
        { label: "Telegram", mark: "telegram" },
        { label: "WhatsApp", mark: "whatsapp" },
        { label: "Microsoft Teams", mark: "teams" },
        { label: "Discord", mark: "discord" },
        { label: "web embed" },
      ],
    },
    link: { label: "See Channels", href: "/product/channels" },
  },
  {
    id: "sessions",
    label: "Stateful sessions",
    layer: "runtime",
    icon: "sessions",
    line: "Long-running jobs continue after disconnects, pause cleanly when human input is needed, and resume days later with full history.",
    config: {
      kind: "timeline",
      rows: [
        ["09:14", "Running"],
        ["09:18", "Paused for approval"],
        ["09:25", "Sandbox sleeping"],
        ["Next day 08:02", "Resumed with files intact"],
      ],
    },
  },
  {
    id: "approvals",
    label: "Human approvals",
    layer: "runtime",
    icon: "approvals",
    line: "Gate risky tool calls with Approve and Deny cards.",
    config: { kind: "approve", text: "Update invoice #4812 in NetSuite" },
    link: { label: "See Security and governance", href: "/product/security" },
  },
  {
    id: "sharing",
    label: "Multi-user sharing",
    layer: "runtime",
    icon: "sharing",
    line: "Share agents and chats privately or across a project with viewer and participant roles, isolated cloud sandboxes per user, and per-person or shared app logins.",
    config: {
      kind: "chips",
      chips: [
        { label: "3 teammates", on: true },
        { label: "viewer" },
        { label: "participant" },
      ],
    },
  },
  {
    id: "schedules",
    label: "Schedules & triggers",
    layer: "runtime",
    icon: "schedules",
    line: "Run agents on a cron schedule or trigger them from connected apps.",
    config: {
      kind: "kv",
      rows: [
        ["schedule", "Mon 07:00 UTC"],
        ["event", "HubSpot deal won"],
      ],
    },
    link: { label: "See AI Automations", href: "/product/automations" },
  },
  {
    id: "sandboxes",
    label: "Cloud sandboxes / Docker",
    layer: "runtime",
    icon: "sandbox",
    line: "Self-host in Docker or connect cloud sandboxes for per-run isolation.",
    config: {
      kind: "flow",
      steps: [
        { title: "Runner", sub: "Brain: thinking, MCP & app calls" },
        {
          title: "Cloud sandbox",
          sub: "Hands: bash & code, auto-stops after 5m idle",
        },
      ],
      via: "wakes on command",
    },
    link: { label: "See Self-host", href: "/product/self-host" },
  },
  {
    id: "volumes",
    label: "S3 volumes",
    layer: "runtime",
    icon: "volumes",
    line: "Every session gets its own working folder and every agent gets a persistent home volume mounted over S3.",
    config: {
      kind: "kv",
      rows: [
        ["cwd/", "session volume"],
        ["agent-files/", "home volume rw"],
      ],
      tag: "backed by S3 with scoped credentials",
    },
  },
  {
    id: "apps",
    label: "MCPs & 1,000+ apps",
    layer: "runtime",
    icon: "apps",
    line: "Connect remote MCP servers and 1,000+ apps with per-tool permissions.",
    config: {
      kind: "chips",
      chips: [
        { label: "Calendar", mark: "calendar" },
        { label: "Notion", mark: "notion" },
        { label: "HubSpot", mark: "hubspot" },
      ],
    },
  },
  {
    id: "secrets",
    label: "Secrets vault",
    layer: "runtime",
    icon: "secrets",
    line: "Model keys, MCP tokens, and OAuth tokens stay behind placeholders in cloud sandboxes; custom secrets live encrypted in the vault, out of configs, chat, and traces.",
    config: {
      kind: "flow",
      steps: [
        { title: "AES-256 Vault" },
        { title: "Placeholder in sandbox" },
        { title: "Real header swapped only on target host" },
      ],
      tag: "Redacted in traces",
    },
    link: { label: "See Security and governance", href: "/product/security" },
  },
  {
    id: "api",
    label: "Streaming & HTTP API",
    layer: "runtime",
    icon: "api",
    line: "Call any agent over HTTP with SSE or NDJSON streaming, or launch detached background runs.",
    config: {
      kind: "kv",
      rows: [
        ["POST", "/services/agent/v0/invoke"],
        ["", "SSE · NDJSON"],
      ],
    },
  },
];

/** The core: eight open building blocks of the agent. */
export const AGENT_NODES: DiagramNode[] = [
  {
    id: "instructions",
    label: "Instructions (AGENTS.md)",
    layer: "agent",
    icon: "instructions",
    line: "Your `AGENTS.md` instructions, skills, volumes, tools, and permissions move with the agent.",
    config: { kind: "kv", rows: [["instructions", "AGENTS.md"]] },
  },
  {
    id: "harness",
    label: "Harness (Claude Code, Codex, Pi)",
    layer: "agent",
    icon: "harness",
    line: "Pick the harness that fits the job and switch in one configuration change.",
    config: {
      kind: "options",
      options: [
        { label: "Pi", sub: "default, all providers", mark: "pi", on: true },
        {
          label: "Claude Code",
          sub: "Claude models + Pro/Max",
          mark: "claude",
        },
        { label: "Codex", sub: "OpenAI models", mark: "chatgpt" },
      ],
    },
  },
  {
    id: "model",
    label: "Model or subscription",
    layer: "agent",
    icon: "model",
    line: "Run agents on your Claude Pro or Max plan, your ChatGPT subscription, 13+ API providers, Bedrock, Vertex, OpenAI-compatible endpoints, or local Ollama models.",
    config: {
      kind: "chips",
      chips: [
        { label: "Claude Pro/Max", mark: "claude" },
        { label: "ChatGPT plan", mark: "chatgpt" },
        { label: "Ollama / custom endpoint", mark: "ollama" },
      ],
    },
  },
  {
    id: "skills",
    label: "Skills (SKILL.md)",
    layer: "agent",
    icon: "skills",
    line: "Import `SKILL.md` folders from GitHub and share one skill across many agents.",
    config: {
      kind: "kv",
      rows: [
        ["", "order-review"],
        ["", "pdf-brief"],
        ["", "pr-checklist"],
      ],
      tag: "executable_files: off",
    },
  },
  {
    id: "tools",
    label: "MCPs & tools",
    layer: "agent",
    icon: "tools",
    line: "Instructions, skills, volumes, tools, and permissions live in the agent's versioned configuration, separate from the harness and model.",
    config: { kind: "kv", rows: [["MCPs", "Calendar + Notion"]] },
  },
  {
    id: "permissions",
    label: "Permissions",
    layer: "agent",
    icon: "permissions",
    line: "Wire remote MCP servers and 1,000+ integrations with per-tool Allow, Ask, or Deny rules.",
    config: { kind: "seg", options: ["Allow", "Ask", "Deny"], on: 1 },
    link: { label: "See Security and governance", href: "/product/security" },
  },
  {
    id: "subagents",
    label: "Subagents",
    layer: "agent",
    icon: "subagents",
    line: "Let lead agents call or spawn subagents in their own sessions with human approval gates.",
    config: {
      kind: "tree",
      lead: "Lead triage",
      subs: ["Document verifier", "Payout checker"],
    },
  },
  {
    id: "files",
    label: "Filesystem (S3 volumes)",
    layer: "agent",
    icon: "files",
    line: "Attach up to eight shared read or read-write volumes so multiple agents work from the same files across every sleep and wake cycle.",
    config: {
      kind: "kv",
      rows: [
        ["drives/company-brain", "rw"],
        ["drives/pricing-rules", "read-only"],
      ],
    },
  },
];

/** Selected when the page loads. */
export const DEFAULT_NODE = "sessions";

/* ── without / with ───────────────────────────────────────────── */

export const WITHOUT_LABEL = "Laptop or custom scripts";
export const WITH_LABEL = "Managed AI agents";
export const WITHOUT_WITH: [string, string][] = [
  [
    "Run dies when the tab closes",
    "Durable sessions stop, sleep, wake, and stream over HTTP",
  ],
  [
    "Full VM running while the model thinks",
    "Brain runs lightweight; cloud sandboxes wake only for commands",
  ],
  [
    "API keys sitting in local `.env` files",
    "Vault-managed secrets and host-scoped placeholders in cloud sandboxes",
  ],
  [
    "One person, one machine, local files",
    "Multi-user sharing, S3 volumes, Approve/Deny cards, and 7 channels",
  ],
];

/* ── what you can build ───────────────────────────────────────── */

export interface UseCaseRow {
  key: string;
  value: string;
  mark?: MarkName;
  tone?: "ok" | "y";
}
export interface UseCase {
  tab: string;
  title: string;
  body: string;
  card: {
    title: string;
    /** A short status on the right of the card title. */
    meta?: string;
    marks?: MarkName[];
    rows: UseCaseRow[];
    approval?: string;
    link?: { label: string; href: string };
  };
}

export const USE_CASES: UseCase[] = [
  {
    tab: "AI coworkers",
    title: "Shared coworkers for your team or clients",
    body: "Put an Order to cash or support coworker in Slack and the Agenta workspace. Everyone on the team chats with the same agent, while risky writes wait for human approval.",
    card: {
      title: "Order to cash coworker",
      marks: ["slack", "agenta"],
      rows: [
        { key: "harness", value: "Pi", mark: "pi" },
        { key: "model", value: "Claude Sonnet", mark: "claude" },
        { key: "volumes", value: "finance-policies read-only" },
      ],
      approval: "posting invoice #4812",
    },
  },
  {
    tab: "AI automations",
    title: "Background agents on schedules and app events",
    body: "Run agents on a cron schedule or trigger them from connected apps. Every run keeps its full transcript, retries transient errors, and flags failures in the app.",
    card: {
      title: "Weekly competitor check",
      meta: "3 completed runs",
      rows: [
        { key: "schedule", value: "Mon 07:00 UTC" },
        { key: "CRM intake", value: "HubSpot deal won", mark: "hubspot" },
      ],
      link: { label: "AI Automations", href: "/product/automations" },
    },
  },
  {
    tab: "Personal and CEO assistants",
    title: "Private assistants on the AI plan you pay for",
    body: "Connect your calendar, notes, and internal docs to a private agent running on your Claude or ChatGPT plan. Pause long research overnight and pick up in the morning.",
    card: {
      title: "Executive brief assistant",
      rows: [
        { key: "visibility", value: "private" },
        { key: "subscription", value: "Claude Pro", mark: "claude" },
        { key: "MCPs", value: "Calendar + Notion" },
        { key: "home volume", value: "ceo-notes" },
        { key: "status", value: "sleeping → ready", tone: "ok" },
      ],
    },
  },
  {
    tab: "Multi-agent systems",
    title: "Specialized crews that hand work between agents",
    body: "Break complex processes like Insurance claims into a lead agent and specialist subagents. Each subagent runs in its own session with the caller's permissions, and only a person can approve sensitive actions.",
    card: {
      title: "Insurance claims crew",
      rows: [
        { key: "Lead triage", value: "lead agent", tone: "y" },
        { key: "Document verifier", value: "subagent" },
        { key: "Payout checker", value: "subagent" },
        { key: "status", value: "paused for adjuster approval", tone: "y" },
      ],
      link: { label: "See Agent builder", href: "/product/agent-builder" },
    },
  },
  {
    tab: "Software factories",
    title: "Sandboxed coding agents that build, test, and ship",
    body: "Run Claude Code or Codex inside isolated cloud sandboxes with persistent S3 workspaces. Agents clone repos, run test suites, and open pull requests while your team reviews every step.",
    card: {
      title: "Release QA agent",
      rows: [
        { key: "harness", value: "Claude Code", mark: "claude" },
        { key: "cloud sandbox", value: "isolated" },
        { key: "S3 volume", value: "repo-cache" },
        { key: "trace", value: "14 tool calls" },
        { key: "PR #912", value: "opened", mark: "github", tone: "ok" },
      ],
    },
  },
];

/* ── FAQ ──────────────────────────────────────────────────────── */

/** Plain text; `stars` is the GitHub star count from githubStats.ts. */
export const managedFaqs = (
  stars: string,
): { question: string; answer: string }[] => [
  {
    question:
      "How is Managed AI agents different from running Claude Code or Codex myself?",
    answer:
      "Claude Code and Codex are great harnesses for one person at a terminal. Agenta runs those same harnesses (plus Pi) inside a managed runtime: durable sessions that stop, sleep, and wake, S3-backed volumes, isolated cloud sandboxes, human-in-the-loop approvals, 7 channels, schedules, and multi-user sharing.",
  },
  {
    question: "How is Agenta different from n8n or Dify?",
    answer:
      "n8n centers on fixed node-by-node workflows that you rewire when rules change. Dify does not let you choose between Claude Code, Codex, and Pi or run on your Claude and ChatGPT subscriptions. Agenta combines open agent harnesses, reusable GitHub skills, S3 shared volumes, and a multi-user managed runtime you can self-host under the MIT license.",
  },
  {
    question: "Can I switch harnesses or models without rebuilding my agents?",
    answer:
      "Yes. Instructions, skills, volumes, tools, and permissions live in the agent's versioned configuration, separate from the harness and model. Switch between Pi, Claude Code, and Codex, or move from one model provider to another, in one configuration change. Note that Claude Code runs Claude models, Codex runs OpenAI models, and Pi runs OpenAI, Anthropic, Gemini, Bedrock, Vertex, OpenAI-compatible endpoints, and Ollama.",
  },
  {
    question: "How do secrets and sandbox isolation work?",
    answer:
      "Agenta Cloud is SOC 2 Type II certified, and every run gets its own isolated cloud sandbox so one user's agent cannot see another's files or keys. Model keys, HTTP MCP tokens, connected-app OAuth tokens, and Claude subscription tokens stay out of the sandbox behind host-scoped placeholders (except AWS Bedrock and Google Vertex SDK keys). Custom secrets are stored encrypted in the vault, kept out of agent configs, chat, and traces, and bound explicitly to the sandbox environment when needed.",
  },
  {
    question: "Can I run agents on my Claude or ChatGPT subscription?",
    answer:
      "Yes. Connect a Claude Pro or Max plan for Claude Code agents (on Agenta Cloud or self-hosted), or sign in with your ChatGPT plan for Pi agents on Agenta Cloud. Model calls on your own plan or API key do not spend Agenta model credits.",
  },
  {
    question:
      "Is it open source, and can I self-host it for my team or clients?",
    answer: `Yes. Agenta is MIT licensed with ${stars} GitHub stars and deploys with Docker Compose or Kubernetes Helm. Self-hosted deployments include the full agent runtime, workspace, channels, MCP gateway, and tracing. Run agents locally in your Docker stack for trusted teams, or connect cloud sandboxes for per-run isolation.`,
  },
];
