// Content of the Agent builder product page (/product/agent-builder).

/** The hero tour: one Builder chat per step (HeroApp presets "builder-*"). */
export const BUILDER_TOUR_STEPS = [
  { preset: "builder-scope", title: "Describe the job", ms: 7000 },
  { preset: "builder-configure", title: "Build and configure", ms: 5500 },
  { preset: "builder-test", title: "Test on real cases", ms: 5500 },
  { preset: "builder-maintain", title: "Maintain it", ms: 6000 },
];

export interface SystemAgent {
  name: string;
  desc: string;
  when: string;
  approval?: boolean;
}

export interface AgentSystem {
  name: string;
  sub: string;
  meta: string;
  agents: SystemAgent[];
}

export const AGENT_SYSTEMS: AgentSystem[] = [
  {
    name: "Order to cash",
    sub: "From emailed customer PO to matched payment",
    meta: "5 agents · Human sign-off on exceptions & payouts",
    agents: [
      {
        name: "PO intake",
        desc: "Extracts line items from emailed PDFs, matches SKUs against your catalog, and flags missing codes.",
        when: "On every order email",
      },
      {
        name: "Credit & margin check",
        desc: "Checks customer credit limits and discount rules before an order reaches fulfillment.",
        when: "After PO intake",
      },
      {
        name: "ERP order drafter",
        desc: "Creates the draft sales order and sends pricing or stock exceptions to ops in Slack.",
        when: "When approved",
        approval: true,
      },
      {
        name: "Collections chaser",
        desc: "Ranks overdue invoices by account history and drafts tailored payment reminders.",
        when: "Every Monday · 09:00",
        approval: true,
      },
      {
        name: "Cash application",
        desc: "Matches incoming remittance emails and payment references against open invoices.",
        when: "Daily · 18:00",
      },
    ],
  },
  {
    name: "Procure to pay",
    sub: "From supplier invoice arrival to approved payout",
    meta: "5 agents · 3-way match before money moves",
    agents: [
      {
        name: "Invoice capture",
        desc: "Reads supplier PDFs in any layout and extracts vendor, VAT, line items and due dates.",
        when: "On new AP email",
      },
      {
        name: "3-way matcher",
        desc: "Matches each invoice against the purchase order and goods receipt, flagging price variances.",
        when: "After capture",
      },
      {
        name: "Duplicate & bank check",
        desc: "Flags duplicate invoice numbers and changed vendor bank details before payout.",
        when: "Before routing",
      },
      {
        name: "Approver router",
        desc: "Posts a 3-line summary and variance notes to the right budget owner in Slack or Teams.",
        when: "When matched",
        approval: true,
      },
      {
        name: "Supplier chaser",
        desc: "Follows up with vendors on missing order confirmations and slipped delivery dates.",
        when: "Every Tuesday · 10:00",
      },
    ],
  },
  {
    name: "Insurance claims",
    sub: "From first notice of loss to adjuster sign-off",
    meta: "5 agents · Adjuster approves every settlement",
    agents: [
      {
        name: "FNOL intake",
        desc: "Turns claim forms, repair estimates and photos into a structured claim record.",
        when: "On new claim",
      },
      {
        name: "Coverage checker",
        desc: "Checks active policy dates, deductibles and exclusions against the reported loss.",
        when: "After intake",
      },
      {
        name: "Missing-docs chaser",
        desc: "Drafts clear follow-ups to policyholders or brokers when receipts or reports are missing.",
        when: "Every 48 hours",
        approval: true,
      },
      {
        name: "Adjuster brief",
        desc: "Prepares a decision memo with policy citations and recommended payout for sign-off.",
        when: "When file is complete",
        approval: true,
      },
      {
        name: "Subrogation scout",
        desc: "Reviews closed files to flag third-party recovery cases worth pursuing.",
        when: "Every Friday · 14:00",
      },
    ],
  },
  {
    name: "Record to report",
    sub: "Faster month-end close with fewer spreadsheet chases",
    meta: "5 agents · Controller reviews exceptions",
    agents: [
      {
        name: "Transaction coder",
        desc: "Categorizes bank and card transactions using your chart of accounts and past rulings.",
        when: "Daily · 07:00",
      },
      {
        name: "Receipt chaser",
        desc: "Pings team members in Slack for missing receipts above your expense threshold.",
        when: "Every Thursday",
      },
      {
        name: "Reconciliation prep",
        desc: "Matches ledger lines to bank statements and parks uncertain items in a review queue.",
        when: "Month-end",
      },
      {
        name: "Variance writer",
        desc: "Drafts plain-language explanations for budget-vs-actual swings across departments.",
        when: "Before close",
      },
      {
        name: "Weekly cash brief",
        desc: "Summarizes cash in, cash out and overdue risks for finance leadership.",
        when: "Every Friday · 16:00",
        approval: true,
      },
    ],
  },
  {
    name: "Sales pipeline",
    sub: "From inbound inquiry or target list to clean CRM",
    meta: "5 agents · Reps approve outgoing messages",
    agents: [
      {
        name: "Account researcher",
        desc: "Researches target accounts, hiring signals and company news into concise briefs.",
        when: "Every morning",
      },
      {
        name: "Inbound qualifier",
        desc: "Scores new inquiries against your ICP rules, answers product questions and books calls.",
        when: "On new lead",
      },
      {
        name: "RFQ quote drafter",
        desc: "Matches emailed specs against your price list and drafts a ready-to-send quote.",
        when: "On new quote request",
        approval: true,
      },
      {
        name: "Call-to-CRM updater",
        desc: "Extracts deal stage, blockers and next steps from call notes into CRM fields.",
        when: "After each call",
      },
      {
        name: "Stalled-deal nudger",
        desc: "Flags quiet opportunities and drafts tailored follow-ups from the thread history.",
        when: "Every Thursday",
        approval: true,
      },
    ],
  },
  {
    name: "Content & SEO",
    sub: "From Search Console signals to published distribution",
    meta: "5 agents · Editorial review before publish",
    agents: [
      {
        name: "Keyword & gap finder",
        desc: "Pulls striking-distance queries from Search Console and flags missing topic pages.",
        when: "Every Monday",
      },
      {
        name: "Brief & draft writer",
        desc: "Builds structured SEO briefs and drafts posts in your brand voice inside Notion.",
        when: "After topic pick",
        approval: true,
      },
      {
        name: "Distribution adapter",
        desc: "Turns live posts into LinkedIn drafts and monthly newsletter sections.",
        when: "When a post ships",
        approval: true,
      },
      {
        name: "Competitor watch",
        desc: "Tracks rival pricing and product pages and posts weekly diffs in Slack.",
        when: "Every Friday",
      },
      {
        name: "Decay reviewer",
        desc: "Flags slipping pages and recommends targeted refreshes based on click trends.",
        when: "First of the month",
      },
    ],
  },
];

export const BUILDER_FAQS: { question: string; answer: string }[] = [
  {
    question:
      "How is this different from prompting Claude Code, Cursor or building in n8n?",
    answer:
      "Coding agents assume an engineer will wire hosting, auth, schedules, channels and approvals by hand. Workflow tools like n8n make you build and maintain every branch yourself. Agenta's Builder is purpose-built for business agents: it interviews you on edge cases, configures the agent, tools, permissions and schedules in one place, tests it on real examples, and stays around to debug and optimize it after launch.",
  },
  {
    question: "Can I edit what the Builder creates, or am I locked into chat?",
    answer:
      "You have full control at every step. Every agent is a transparent configuration of instructions, skills, models, integrations, triggers and permissions. You inspect every diff before approving, edit any field directly in the UI, and revert to any earlier version in one click.",
  },
  {
    question:
      "How do I stop an agent from taking the wrong action in a live system?",
    answer:
      'You set <a href="/product/security">permissions down to the individual tool action</a>: allow, deny, or ask a person first. Approval cards appear in the Agenta workspace, Slack, Microsoft Teams or Telegram with Approve and Deny buttons. The Builder itself runs strictly with your permissions and asks before creating or editing any agent, schedule or trigger.',
  },
  {
    question: "Can non-technical people on my team build or update agents?",
    answer:
      "Yes. Operators in finance, ops or sales can build workflows directly by answering the Builder's questions, or take over after engineering or an agency hands off the first version with integrations and permissions already wired.",
  },
  {
    question: "Which models and subscriptions does it work with?",
    answer:
      "Run agents on your Claude or ChatGPT subscription, bring your own API keys (OpenAI, Anthropic, Gemini, OpenRouter, Azure, Bedrock, Vertex), or connect self-hosted models through Ollama or any OpenAI-compatible endpoint. You can test cheaper models side by side before switching.",
  },
  {
    question:
      "Can my whole team or my clients use the agents without per-seat fees?",
    answer:
      'Yes. Agenta has no per-seat pricing on any plan. Share an agent in the Agenta workspace or deploy it to <a href="/product/channels">Slack, Microsoft Teams, Discord, WhatsApp, Telegram, Linear or your website</a>. For connected tools, you choose per app whether everyone shares one account or uses their own login.',
  },
  {
    question: "Is it open source? Can we run it on our own servers?",
    answer:
      'Yes. The Builder is part of Agenta, which is open source. Use it in our cloud or <a href="/product/self-host">self-host on your own servers</a> with Docker Compose or Helm, with a free registration key for unlimited projects and an Enterprise license for advanced roles, in-app SSO and audit logs.',
  },
];
