// Content of the Channels product page (/product/channels).

export const START_FREE = "https://cloud.agenta.ai/";

export const DOCS = {
  slack: "https://agenta.ai/docs/guides/connect-slack",
  telegram: "https://agenta.ai/docs/self-host/channels/telegram-hosted-bot",
  teams: "https://agenta.ai/docs/guides/connect-microsoft-teams",
  whatsapp: "https://agenta.ai/docs/guides/connect-whatsapp",
  discord: "https://agenta.ai/docs/guides/connect-discord",
  linear: "https://agenta.ai/docs/guides/connect-linear",
  embed: "https://agenta.ai/docs/guides/embed-an-agent",
  workspace: "https://agenta.ai/docs/guides/share-agents-and-chats",
  apiOverview: "https://agenta.ai/docs/reference/agents/overview",
  apiInvoke: "https://agenta.ai/docs/reference/agents/invoke-an-agent",
  selfHost: "https://agenta.ai/docs/self-host/quick-start",
} as const;

export interface HeroStage {
  id: string;
  title: string;
  sub: string;
}

export const HERO_STAGES: HeroStage[] = [
  {
    id: "team",
    title: "Team chat and issues",
    sub: "Slack, Teams, Discord, and Linear",
  },
  {
    id: "direct",
    title: "Phone and customer chat",
    sub: "Telegram and WhatsApp",
  },
  { id: "apps", title: "Website and API", sub: "Embed or build your app" },
];

export type ChannelKey =
  | "slack"
  | "telegram"
  | "teams"
  | "whatsapp"
  | "discord"
  | "linear"
  | "widget"
  | "workspace"
  | "api";

export type ChannelMark =
  | "slack"
  | "telegram"
  | "teams"
  | "whatsapp"
  | "discord"
  | "linear"
  | "agenta"
  | "widget"
  | "api";

export interface ChannelExample {
  id: ChannelKey;
  tab: string;
  mark: ChannelMark;
  kicker: string;
  title: string;
  body: string;
  docsLabel: string;
  docsHref: string;
  cardTitle: string;
  cardPill?: string;
  kind: "chat" | "rows" | "sessions" | "api";
  say?: string;
  reply?: string;
  approval?: string;
  rows?: { title: string; sub: string; mark?: ChannelMark }[];
  code?: string;
}

export const CHANNEL_EXAMPLES: ChannelExample[] = [
  {
    id: "slack",
    tab: "Slack",
    mark: "slack",
    kicker: "Example · Slack",
    title: "Sales and operations desk inside Slack",
    body: "Mention the agent in #ops-orders to check purchase orders, pull records, and draft bills right where the team works. Scheduled briefs post on their own, and sensitive writes pause for approval in the thread.",
    docsLabel: "Read Slack docs",
    docsHref: DOCS.slack,
    cardTitle: "#ops-orders",
    kind: "chat",
    say: "Check Acme Supply PO #4812 and draft the Xero bill.",
    reply: "Matched all 6 lines ($6,420) against the carrier receipt.",
    approval: "Post bill to Xero",
  },
  {
    id: "telegram",
    tab: "Telegram",
    mark: "telegram",
    kicker: "Example · Telegram",
    title: "Your Chief of Staff on your phone",
    body: "Get a morning brief on your commute, ask for quick research, and sign off on drafts without opening a laptop. Restrict the bot to yourself or a small leadership group.",
    docsLabel: "Read Telegram docs",
    docsHref: DOCS.telegram,
    cardTitle: "Chief of Staff",
    kind: "rows",
    rows: [
      { title: "Morning brief", sub: "2 proposals waiting for review" },
      { title: "Acme Supply", sub: "Revised schedule for PO #4812" },
    ],
    approval: "Send reply to Acme Supply",
  },
  {
    id: "teams",
    tab: "Microsoft Teams",
    mark: "teams",
    kicker: "Example · Microsoft Teams",
    title: "IT and back-office helpdesk in Teams",
    body: "Employees ask your agent for access, policy answers, or ticket updates directly in Teams chats and channels. Requests that touch live systems pause until an IT lead approves in the same thread.",
    docsLabel: "Read Microsoft Teams docs",
    docsHref: DOCS.teams,
    cardTitle: "IT helpdesk",
    kind: "chat",
    say: "I need read access to the staging database for this sprint.",
    reply: "Role policy verified. Waiting for IT lead sign-off.",
    approval: "Grant staging read access",
  },
  {
    id: "whatsapp",
    tab: "WhatsApp",
    mark: "whatsapp",
    kicker: "Example · WhatsApp",
    title: "Order updates and client intake on WhatsApp",
    body: "Customers and field teams text your WhatsApp Business number for delivery status, quotes, or issue intake without installing another app. They can send photos or documents and get grounded answers back.",
    docsLabel: "Read WhatsApp docs",
    docsHref: DOCS.whatsapp,
    cardTitle: "Order support",
    kind: "chat",
    say: "Pallet 2 from PO #4812 arrived damaged. Here is a photo.",
    reply:
      "Logged claim #904 and scheduled a replacement pallet for tomorrow morning.",
  },
  {
    id: "discord",
    tab: "Discord",
    mark: "discord",
    kicker: "Example · Discord",
    title: "Community and developer support in Discord",
    body: "Answer developer questions in your Discord server without pulling engineers out of deep work. Every mention opens a clean thread, and the agent pulls real answers from your docs and GitHub issues.",
    docsLabel: "Read Discord docs",
    docsHref: DOCS.discord,
    cardTitle: "#help-desk",
    kind: "chat",
    say: "How do webhook retries work when our endpoint times out?",
    reply:
      "Agenta retries with exponential backoff and logs every attempt in your delivery history.",
  },
  {
    id: "linear",
    tab: "Linear",
    mark: "linear",
    kicker: "Example · Linear",
    title: "Bug triage inside Linear issues",
    body: "Mention the agent in an issue, or delegate the issue to it. The agent reads the issue and its comments, works with the tools you connect, and answers in Linear. Sensitive actions pause for approval there.",
    docsLabel: "Read Linear docs",
    docsHref: DOCS.linear,
    cardTitle: "ENG-482 Export fails on large files",
    kind: "chat",
    say: "@Triage agent find the cause and draft a fix.",
    reply:
      "The export stops after 30 seconds. I drafted a fix that splits large files.",
    approval: "Open pull request in GitHub",
  },
  {
    id: "widget",
    tab: "Website widget",
    mark: "widget",
    kicker: "Example · Website widget",
    title: "Customer support inside your website or portal",
    body: "Put a trained support agent inside your help center or customer portal with no extra sign-in. The agent sees which page the customer is viewing and handles account questions right where they get stuck.",
    docsLabel: "Read embed docs",
    docsHref: DOCS.embed,
    cardTitle: "Support chat",
    cardPill: "Billing",
    kind: "chat",
    say: "Why is there an extra $420 line on invoice #4812?",
    reply:
      "That is rush freight approved on Tuesday. Want me to apply your account credit?",
  },
  {
    id: "workspace",
    tab: "Agenta workspace",
    mark: "agenta",
    kicker: "Example · Agenta workspace",
    title: "One shared home for your whole team",
    body: "Build, test, and chat with agents directly in Agenta on desktop or phone. Every conversation from Slack, Teams, Telegram, WhatsApp, Discord, Linear, and your website also shows up here with full traces.",
    docsLabel: "Read workspace docs",
    docsHref: DOCS.workspace,
    cardTitle: "Team sessions",
    kind: "sessions",
    rows: [
      { title: "PO #4812 credit check", sub: "#ops-orders", mark: "slack" },
      { title: "Morning brief", sub: "Chief of Staff", mark: "telegram" },
      { title: "Billing question", sub: "Support chat", mark: "widget" },
    ],
  },
  {
    id: "api",
    tab: "HTTP API",
    mark: "api",
    kicker: "Example · HTTP API",
    title: "Custom AI features inside your product",
    body: "Power an in-app copilot, onboarding portal, or backend workflow from one endpoint. You own the interface, and Agenta runs the agent, tools, files, and approvals behind it.",
    docsLabel: "Read API docs",
    docsHref: DOCS.apiOverview,
    cardTitle: "Client onboarding portal",
    kind: "api",
    code: "POST /services/agent/v0/invoke",
    rows: [
      { title: "Your frontend", sub: "Streams answers and approval prompts" },
      { title: "Agenta runtime", sub: "Runs tools, sandboxes, and files" },
    ],
  },
];

export const SHIPPED_APPS = [
  {
    title: "Customer support copilot",
    sub: "Answers inside your help center",
    kind: "Widget",
  },
  {
    title: "Client onboarding portal",
    sub: "Custom frontend powered by Agenta",
    kind: "API",
  },
  {
    title: "Finance request desk",
    sub: "Internal portal with Slack approvals",
    kind: "Widget",
  },
  {
    title: "Order and claims assistant",
    sub: "WhatsApp chat backed by your ERP",
    kind: "API",
  },
] as const;

export const CHANNEL_FAQS = [
  {
    question:
      "Do my teammates or customers need an Agenta account to talk to an agent?",
    answer:
      "No. Anyone in Slack, Microsoft Teams, Discord, WhatsApp, Telegram, Linear, or on your website widget can message the agent without an Agenta login. Only people building agents or reviewing runs in Agenta need an account, and Agenta has no per-seat pricing on any plan.",
  },
  {
    question:
      "How do approvals work inside Slack, Teams, WhatsApp, or the website widget?",
    answer:
      'When an agent tries to run an action you marked as "Ask first", it pauses and shows a plain-word Approve and Deny card right in the chat. Approving runs that action and continues; denying blocks it. This works across Slack, Microsoft Teams, Telegram, WhatsApp, Discord, Linear, the website widget, and the Agenta workspace.',
  },
  {
    question: "Does an agent share context across channels?",
    answer:
      "Every channel runs the same agent with the same instructions, skills, tools, permissions, and shared volumes. Each chat or thread keeps its own conversation history so teams do not talk over each other, and signed-in users on your website widget keep their history across devices.",
  },
  {
    question:
      "Can an agent post updates on its own, or does someone have to message it first?",
    answer:
      "Yes. Turn on proactive posting and scheduled or event-triggered automations can post summaries and alerts straight into channels like #ops-orders without waiting for a mention. On WhatsApp, replies follow Meta's standard 24-hour customer reply window. In Linear, the agent answers mentions, replies, and delegated issues, and does not post on its own.",
  },
  {
    question: "Can agencies use their own bot name and logo for clients?",
    answer:
      "Yes. You can connect a custom Slack app, Telegram bot, Microsoft Teams bot, Discord bot, Linear app, or WhatsApp Business number under your own or your client's brand. On the website widget, you customize the display name, avatar, greeting, starter prompts, colors, and allowed domains.",
  },
  {
    question: "Do you support email as a channel?",
    answer:
      "Not yet as a native channel. Today Agenta supports the Agenta workspace, Slack, Microsoft Teams, Telegram, WhatsApp Business, Discord, Linear, the website widget, and the HTTP API. You can still connect Gmail through Integrations so an agent reads, drafts, or sends emails as part of a workflow.",
  },
] as const;
