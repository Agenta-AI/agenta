// Content of the Team workspace product page (/product/team-workspace).

export const START_FREE = "https://cloud.agenta.ai/";
export const DOCS =
  "https://agenta.ai/docs/guides/publish/share-agents-and-chats";
export const TRUST_CENTER = "https://trustcenter.agenta.ai/";

export interface Coworker {
  tab: string;
  icon: string;
  title: string;
  body: string;
  reads: string;
  delivers: string;
  link: { label: string; href: string };
  card: { title: string; rows: [string, string, boolean?][]; action: string };
}

export const COWORKERS: Coworker[] = [
  {
    tab: "CEO assistant",
    icon: "briefcase",
    title: "CEO assistant",
    body: "Prepares board memos, pulls weekly updates across teams, and drafts follow-ups grounded in leadership priorities. Keeps executive context in one place instead of ten browser tabs.",
    reads: "Q4 board memo, weekly team notes, financial summary",
    delivers: "Board briefs, action lists, ready-to-send drafts",
    link: { label: "Explore Agent builder", href: "/product/agent-builder" },
    card: {
      title: "CEO assistant",
      rows: [
        ["Summary", "ARR up 14% QoQ; 2 enterprise deals pending legal review."],
        ["Draft ready", "q4-board-memo.docx", true],
      ],
      action: "Open memo",
    },
  },
  {
    tab: "Sales research",
    icon: "search",
    title: "Sales research",
    body: "Researches target accounts, combines CRM history with your pricing sheet, and prepares a clear brief before every call. Every rep walks in with the same facts.",
    reads: "Pricing sheet, case studies, CRM account history",
    delivers: "Account dossiers, call prep briefs, follow-up drafts",
    link: {
      label: "Explore Managed AI agents",
      href: "/product/managed-ai-agents",
    },
    card: {
      title: "Sales research",
      rows: [
        ["Account", "Northwind Logistics · 240 seats"],
        ["Recommended tier", "Business EU, matched to the pricing sheet"],
      ],
      action: "Share with sales",
    },
  },
  {
    tab: "Copywriting expert",
    icon: "pen",
    title: "Copywriting expert",
    body: "Speaks your company's language and tone. Drafts landing pages, newsletters, and customer announcements directly from your product docs and approved examples.",
    reads: "Brand voice guide, product docs, past campaigns",
    delivers: "On-brand drafts ready for team comments",
    link: { label: "Explore Agent builder", href: "/product/agent-builder" },
    card: {
      title: "Copywriting expert",
      rows: [
        ["Voice source", "brand-voice.md", true],
        ["Draft", "Q4 release announcement in your German and English tone"],
      ],
      action: "Review draft",
    },
  },
  {
    tab: "Video creator",
    icon: "video",
    title: "Video creator",
    body: "Turns briefs and scripts into storyboards, visual assets, and edited clips inside the same workspace as your copy. Review and iterate with your team without juggling five apps.",
    reads: "Campaign brief, brand guidelines, script drafts",
    delivers: "Storyboards, social clips, launch visuals",
    link: {
      label: "Explore Managed AI agents",
      href: "/product/managed-ai-agents",
    },
    card: {
      title: "Video creator",
      rows: [
        ["Asset", "launch-teaser.mp4", true],
        ["Scenes", "Hook, workspace walkthrough, closing card"],
      ],
      action: "Preview cut",
    },
  },
  {
    tab: "Legal assistant",
    icon: "scale",
    title: "Legal assistant",
    body: "Reviews NDAs and customer agreements against your company playbook, flags unusual terms, and drafts redlines for legal sign-off.",
    reads: "MSA playbook, approved fallback clauses, contract drafts",
    delivers: "Clause comparisons, risk summaries, redline notes",
    link: {
      label: "Explore Security and governance",
      href: "/product/security",
    },
    card: {
      title: "Legal assistant",
      rows: [
        [
          "Flagged clause",
          "Liability cap below the playbook floor (Section 8.2)",
        ],
        [
          "Suggested fallback",
          "Standard 12-month fee cap from the MSA playbook",
        ],
      ],
      action: "Approve redline",
    },
  },
  {
    tab: "Back-office",
    icon: "cog",
    title: "Back-office operations",
    body: "Handles recurring workflows like order to cash, procure to pay, and claims processing. Runs across your tools on schedule or events and pauses for human approval on exceptions.",
    reads: "Supplier list, invoice rules, approval thresholds",
    delivers: "Reconciled orders, exception alerts, audit trails",
    link: { label: "Explore AI automations", href: "/product/automations" },
    card: {
      title: "Order to cash",
      rows: [
        ["Exception", "PO #4812 exceeds the $5,000 auto-approve limit"],
        ["Next step", "Post the invoice in Xero after sign-off"],
      ],
      action: "Approve invoice",
    },
  },
];

// `answer` is the plain text (also used for the FAQPage schema); `html` adds the links.
export const WORKSPACE_FAQS: {
  question: string;
  answer: string;
  html?: string;
}[] = [
  {
    question: "How do permissions work in Agenta's team workspace?",
    answer:
      "Every agent and conversation starts private to its creator. When you share a chat, you pick Can view or Can send per teammate or across the project. For each connected app, you choose whether the agent uses one shared team account or each person's own login. See Security and governance for approval gates and audit logs.",
    html: 'Every agent and conversation starts private to its creator. When you share a chat, you pick Can view or Can send per teammate or across the project. For each connected app, you choose whether the agent uses one shared team account or each person\'s own login. See <a href="/product/security">Security and governance</a> for approval gates and audit logs.',
  },
  {
    question: "How is this different from ChatGPT Team or Claude for Work?",
    answer:
      "ChatGPT and Claude are built around individual chats: sharing usually creates a static copy and locks you into one model provider. Agenta gives your team multiplayer conversations in the same thread, a shared company brain across every agent, any model, and MIT open-source self-hosting.",
  },
  {
    question: "Can workspace admins read my private chats?",
    answer:
      "No. Workspace roles do not open another member's private agents or private chats. A conversation becomes visible to colleagues only after you explicitly share it.",
  },
  {
    question: "Do teammates need to be technical to use the workspace?",
    answer:
      "No. IT or an agency sets up the agents, connected tools, and guardrails with Agent builder. Everyone else asks questions in plain language, comments on documents, or talks to the same agents in Slack, Telegram, and Discord.",
    html: 'No. IT or an agency sets up the agents, connected tools, and guardrails with <a href="/product/agent-builder">Agent builder</a>. Everyone else asks questions in plain language, comments on documents, or talks to the same agents in <a href="/product/channels">Slack, Telegram, and Discord</a>.',
  },
  {
    question: "Which AI models and subscriptions can we use?",
    answer:
      "Connect API keys from OpenAI, Anthropic, Google, and open-source providers, or run on your Claude or ChatGPT subscription. You can switch models per agent without rewriting instructions or losing context.",
  },
  {
    question: "Can we self-host the team workspace?",
    answer:
      "Yes. Agenta is MIT open source and runs on your servers with Docker Compose or Helm. Self-hosted workspaces include the same shared volumes, multiplayer chats, and channels as Agenta Cloud. See Self-host.",
    html: 'Yes. Agenta is MIT open source and runs on your servers with Docker Compose or Helm. Self-hosted workspaces include the same shared volumes, multiplayer chats, and channels as Agenta Cloud. See <a href="/product/self-host">Self-host</a>.',
  },
];
