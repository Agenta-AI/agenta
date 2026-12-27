// Content of the Self-host product page (/product/self-host).

export const SELF_HOST_DOCS = "https://agenta.ai/docs/self-host/quick-start";
export const GITHUB_REPO = "https://github.com/Agenta-AI/agenta";
export const SLACK_INVITE =
  "https://join.slack.com/t/agenta-hq/shared_invite/zt-37pnbp5s6-mbBrPL863d_oLB61GSNFjw";

/* ── hero terminal ─────────────────────────────────────────────── */

export type TermLine =
  | { kind: "comment"; text: string }
  | { kind: "command"; prompt: "$" | ">"; text: string }
  | { kind: "output"; text: string };

export interface TermTab {
  id: string;
  label: string;
  lines: TermLine[];
  /** The tab's action: copy these lines, or open this guide. */
  copy?: string;
  guide?: string;
}

const agentPrompt = [
  "npx skills add Agenta-AI/agenta-skills",
  "Help me self-host Agenta with this repository.",
];

export const DEPLOY_TABS: TermTab[] = [
  {
    id: "agent",
    label: "Coding agent",
    copy: agentPrompt.join("\n"),
    lines: [
      {
        kind: "comment",
        text: "# Paste into Claude Code. It walks you through setup and testing.",
      },
      { kind: "command", prompt: "$", text: agentPrompt[0] },
      { kind: "command", prompt: ">", text: agentPrompt[1] },
      {
        kind: "output",
        text: "→ Agenta running at https://agenta.yourcompany.com",
      },
    ],
  },
  {
    id: "docker",
    label: "Docker Compose",
    guide: "https://agenta.ai/docs/self-host/quick-start",
    lines: [
      {
        kind: "comment",
        text: "# Clone hosting files, set the four keys in .env.oss.gh, start the stack",
      },
      {
        kind: "command",
        prompt: "$",
        text: "git clone --depth 1 --filter=blob:none --sparse https://github.com/Agenta-AI/agenta",
      },
      {
        kind: "command",
        prompt: "$",
        text: "cd agenta && git sparse-checkout set hosting/docker-compose api/oss/databases/postgres api/ee/databases/postgres",
      },
      {
        kind: "command",
        prompt: "$",
        text: "cp hosting/docker-compose/oss/env.oss.gh.example hosting/docker-compose/oss/.env.oss.gh",
      },
      {
        kind: "command",
        prompt: "$",
        text: "docker compose -f hosting/docker-compose/oss/docker-compose.gh.yml --env-file hosting/docker-compose/oss/.env.oss.gh --profile with-traefik up -d",
      },
      { kind: "output", text: "→ Agenta ready at http://localhost" },
    ],
  },
  {
    id: "helm",
    label: "Kubernetes (Helm)",
    guide: "https://agenta.ai/docs/self-host/guides/deploy-to-kubernetes",
    lines: [
      {
        kind: "comment",
        text: "# Official Helm chart with automatic database migrations",
      },
      {
        kind: "command",
        prompt: "$",
        text: "git clone --depth 1 --filter=blob:none --sparse https://github.com/Agenta-AI/agenta",
      },
      {
        kind: "command",
        prompt: "$",
        text: "cd agenta && git sparse-checkout set hosting/kubernetes",
      },
      {
        kind: "command",
        prompt: "$",
        text: "cp hosting/kubernetes/oss/values.oss.example.yaml hosting/kubernetes/oss/.values.oss.yaml",
      },
      {
        kind: "command",
        prompt: "$",
        text: "helm install agenta hosting/kubernetes/helm --namespace agenta --create-namespace -f hosting/kubernetes/oss/.values.oss.yaml",
      },
      {
        kind: "output",
        text: "→ Cluster deployed with Traefik ingress at https://agenta.yourcompany.com",
      },
    ],
  },
];

/* ── who runs it ───────────────────────────────────────────────── */

export interface MockRow {
  title: string;
  sub: string;
  tag: string;
  tone?: "ok" | "info" | "plain";
  dot?: boolean;
}

export interface Industry {
  title: string;
  body: string;
  meta: string;
}

export interface Audience {
  tab: string;
  title: string;
  body: string;
  points: string[];
  card?: {
    title: string;
    meta: string;
    metaTone?: "ok" | "mono";
    rows: MockRow[];
  };
  industries?: Industry[];
}

export const AUDIENCES: Audience[] = [
  {
    tab: "Agencies and consultants",
    title: "Deploy a dedicated workspace on your client's servers",
    body: "Install Agenta directly inside a client's cloud or VPC so their data never leaves their control. Build agents and automations once, hand over a working team workspace, and scale without per-seat fees.",
    points: [
      "One repeatable Docker or Helm stack across every client",
      "Client keeps full ownership of data, models, and credentials",
      "No per-seat pricing as client teams grow",
    ],
    card: {
      title: "Client deployments",
      meta: "3 client-owned instances",
      metaTone: "mono",
      rows: [
        {
          title: "Wholesale Distributor (AWS VPC)",
          sub: "Docker Compose · 9 agents · Order to cash & Slack",
          tag: "Client-owned",
          tone: "ok",
          dot: true,
        },
        {
          title: "Regional Logistics Co. (EU Server)",
          sub: "Docker Compose · 14 agents · WhatsApp & Odoo",
          tag: "Client-owned",
          tone: "ok",
          dot: true,
        },
        {
          title: "B2B FinTech Client (Azure AKS)",
          sub: "Helm chart · 22 agents · Teams & Audit log",
          tag: "Client-owned",
          tone: "ok",
          dot: true,
        },
      ],
    },
  },
  {
    tab: "Regulated industries",
    title:
      "Private agent workspaces for insurance, healthcare, banking, and legal",
    body: "Teams in insurance, healthcare, banking, and legal run Agenta inside their perimeter, connect on-prem models, and keep full traces of every agent decision for compliance reviews.",
    points: [
      "Connect on-prem Ollama, vLLM, or NVIDIA NIM endpoints",
      "Full OpenTelemetry trace of every model and tool call",
      "Human approval cards before any write action executes",
    ],
    industries: [
      {
        title: "Insurance claims triage",
        body: "Intake claim packets, cross-check policy terms, and route adjuster summaries inside a private VPC.",
        meta: "Private VPC · Full run trace",
      },
      {
        title: "Healthcare referral intake",
        body: "Extract patient referral forms and update internal scheduling queues with data stored locally.",
        meta: "Local Postgres & S3",
      },
      {
        title: "Banking policy & loan review",
        body: "Apply changing underwriting rules using on-prem OpenAI-compatible models and traceable decisions.",
        meta: "On-prem LLM · Regulator audit",
      },
      {
        title: "Legal contract review",
        body: "Compare redlines against internal playbooks in shared volumes, with human approval before export.",
        meta: "Internal volumes · Approval gate",
      },
    ],
  },
  {
    tab: "Scaling teams and enterprises",
    title: "Proven at companies with tens of thousands of employees",
    body: "Hundreds of growing teams and large organizations self-host Agenta on their Kubernetes clusters, giving departments shared agents, versioned configs, and central access control.",
    points: [
      "Official Helm chart with production replicas and rollout controls",
      "Per-organization SSO, granular roles, and audit logs on Enterprise",
      "Dedicated architecture reviews and custom SLA available",
    ],
    card: {
      title: "Production cluster · Helm v0.133.0",
      meta: "All pods healthy",
      metaTone: "ok",
      rows: [
        {
          title: "Web Studio + FastAPI API",
          sub: "3 replicas · Rolling updates · Ingress TLS",
          tag: "3 / 3 ready",
          tone: "ok",
        },
        {
          title: "Workers + Agent Runner",
          sub: "Queues, schedules, and isolated cloud sandboxes",
          tag: "Active",
          tone: "ok",
        },
        {
          title: "Enterprise governance",
          sub: "Per-org SSO · Granular RBAC · Audit logs enabled",
          tag: "Enterprise key",
          tone: "info",
        },
      ],
    },
  },
  {
    tab: "Homelab and personal",
    title: "Automate your life on your home server",
    body: "Run Agenta on a home box or small VPS with Docker Compose. Connect local Ollama models or your AI subscriptions and talk to personal agents over Telegram, WhatsApp, or chat.",
    points: [
      "Runs cleanly in Docker Compose with local agent execution",
      "Zero monthly platform fees and zero credit metering",
      "Message your agents from your phone on Telegram or WhatsApp",
    ],
    card: {
      title: "home-box.local · Docker Compose",
      meta: "Local runner",
      metaTone: "ok",
      rows: [
        {
          title: "Morning brief & calendar prep",
          sub: "Daily 07:30 · Sends summary to Telegram",
          tag: "Scheduled",
          tone: "plain",
        },
        {
          title: "Receipt & expense tracker",
          sub: "WhatsApp photo → parses totals to local CSV volume",
          tag: "WhatsApp",
          tone: "plain",
        },
        {
          title: "Bills & home maintenance monitor",
          sub: "Weekly check · Flags renewals in chat",
          tag: "Ollama local",
          tone: "plain",
        },
      ],
    },
  },
];

/* ── editions ──────────────────────────────────────────────────── */

export const EDITIONS = {
  oss: {
    name: "Open source",
    price: "MIT · Free forever",
    sub: "The complete Agenta platform running on your own servers, with no seat fees and no credit metering.",
    features: [
      "Every product feature: AI Builder, agents, automations, schedules, and event triggers",
      "Shared team workspace, volumes, and channels (Slack, Teams, WhatsApp, Telegram, Discord, web widget)",
      "1,000+ integrations, MCP gateway, and encrypted secret vault",
      "Self-hosted models (Ollama, OpenAI-compatible), API keys, and AI subscriptions",
      "Full OpenTelemetry tracing, evaluations, and versioned configurations",
      "Docker Compose and official Kubernetes Helm chart",
      "GitHub and Slack community support",
    ],
  },
  enterprise: {
    name: "Self-hosted Enterprise",
    price: "Custom",
    sub: "Same container images, unlocked with a license key for organizations needing enterprise governance and support.",
    /** HTML: the first item is bold and one item links to the Security page. */
    features: [
      "<strong>Everything in Open source</strong>, plus:",
      'Enterprise governance: advanced role-based access control, per-organization SSO, domain verification, and audit logs (<a href="/product/security">see Security and governance</a>)',
      "Multiple organizations on one self-hosted deployment",
      "Custom domains",
      "Deployment, upgrade, and security architecture reviews",
      "Priority support in a private Slack Connect channel",
      "Dedicated support and custom SLA",
    ],
  },
};

/* ── FAQ ───────────────────────────────────────────────────────── */

/** `answer` is HTML (two answers hold inline code or a link). */
export const SELF_HOST_FAQS: { question: string; answer: string }[] = [
  {
    question:
      "How is open-source Agenta different from Agenta Cloud and Enterprise?",
    answer:
      "Open-source Agenta includes every product feature: AI Builder, agents, automations, shared workspace, channels, integrations, MCP gateway, tracing, and evaluations. It has one project per organization until you add a free registration key. Agenta Cloud runs the platform for you. Self-hosted Enterprise runs on your servers and adds governance controls (advanced roles, per-organization SSO, audit logs, multiple organizations), custom domains, deployment help, and a custom SLA.",
  },
  {
    question: "How is self-hosted Agenta different from n8n or OpenClaw?",
    answer:
      "n8n focuses on fixed node-by-node workflows that you rewire whenever business rules change. OpenClaw is built around one person running an assistant on one machine. Agenta gives a whole team or client a shared workspace where our AI Builder creates and maintains agents, connects channels and MCP tools, and traces every run on your servers.",
  },
  {
    question: "Can I self-host Agenta for my clients as an agency?",
    answer:
      "Yes. Under the MIT license, you can deploy Agenta on each client's servers or VPC with no per-seat fees. Clients keep full ownership of their data and workspace, and you get a repeatable stack across accounts.",
  },
  {
    question: "How do agents execute when I self-host?",
    answer:
      "Agents run in a separate runner service. By default, they run locally inside Docker on your server with no extra vendor required. When you want isolated environments for every run, connect the runner to cloud sandboxes and customize the runtime image with extra tools.",
  },
  {
    question: "What infrastructure do I need to deploy Agenta?",
    answer:
      "For Docker Compose, any Linux machine or VPS running Docker and Docker Compose works. For Kubernetes, use a cluster on v1.24+ with Helm v3.10+ and an ingress controller such as Traefik. The stack uses PostgreSQL, Redis, and either the bundled SeaweedFS store or your S3 bucket.",
  },
  {
    question: "How do upgrades and backups work?",
    answer:
      "Upgrades pull the latest published container images and run database migrations (handled automatically by a post-upgrade hook on Helm). You can pin versions per service, and admins get in-app notices when a release or security fix ships. Back up PostgreSQL and your S3 or SeaweedFS bucket with standard tools.",
  },
  {
    question: "Does a self-hosted instance send data back to Agenta?",
    answer:
      "Your prompts, chats, agent files, traces, secrets, and the names and email addresses of your users stay on your servers and are never sent to Agenta. By default, instances send usage and health data (such as the host name, counts, and the email domains of your users) and check for new releases. Turn both off in your environment file with <code>AGENTA_TELEMETRY_ENABLED=false</code> and <code>AGENTA_UPDATE_CHECK_ENABLED=false</code>. A new instance still sends one install ping, and a paid license key keeps telemetry on.",
  },
  {
    question:
      "Can I use self-hosted models like Ollama or my AI subscriptions?",
    answer:
      "Yes. Connect local or on-prem models through Ollama or any OpenAI-compatible endpoint, bring API keys from supported providers, or connect the Claude and ChatGPT subscriptions you already pay for. ChatGPT needs a deployment that can run the Codex harness.",
  },
];
