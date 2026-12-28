// Content of the AI automations product page (/product/automations).

export const START_FREE = "https://cloud.agenta.ai/";
export const DOCS = "https://docs.agenta.ai/";

/* ── hero: the three stages of an automation ──────────────────── */

export interface Stage {
  id: "build" | "run" | "maintain";
  title: string;
  sub: string;
}

export const STAGES: Stage[] = [
  { id: "build", title: "Build", sub: "Describe the workflow in plain words" },
  { id: "run", title: "Run", sub: "Trigger on schedules or app events" },
  {
    id: "maintain",
    title: "Maintain",
    sub: "Debug failures and cut model cost",
  },
];

/** Build: the steps of the workflow preview. `ask` marks the step that waits for a person. */
export const BUILD_STEPS: { title: string; sub: string; ask?: boolean }[] = [
  { title: "New supplier invoice arrives", sub: "Orders inbox" },
  { title: "Read PDF and verify PO totals", sub: "Checks line items and tax" },
  {
    title: "Ask Finance in Slack if off > 5%",
    sub: "Waits for approval",
    ask: true,
  },
  { title: "Post approved bill to Xero", sub: "Logged with full trace" },
];

/** Run: recent runs of the invoice automation. */
export const RECENT_RUNS: {
  title: string;
  sub: string;
  state: string;
  waiting?: boolean;
}[] = [
  {
    title: "Acme Supply · $6,420",
    sub: "Today, 09:14 · +$420 variance",
    state: "Waiting for Finance",
    waiting: true,
  },
  {
    title: "Northstar Freight · $1,890",
    sub: "Today, 08:42 · Posted to Xero",
    state: "Completed",
  },
  {
    title: "Alpine Packaging · $3,140",
    sub: "Yesterday, 16:05 · Posted to Xero",
    state: "Completed",
  },
];

/* ── use cases: one process board per business process ───────── */

export interface ProcessStep {
  name: string;
  desc: string;
  when: string;
  approval?: boolean;
}

export interface Process {
  name: string;
  sub: string;
  starts: string;
  steps: ProcessStep[];
}

export const PROCESSES: Process[] = [
  {
    name: "Procure to pay",
    sub: "From incoming supplier invoice to weekly payment run",
    starts: "Starts on: new supplier invoice + every Friday 09:00",
    steps: [
      {
        name: "Invoice intake",
        desc: "Reads supplier PDFs in any layout and extracts line items, tax, and vendor details.",
        when: "When invoice arrives",
      },
      {
        name: "PO and totals check",
        desc: "Verifies line totals against the purchase order and goods receipt, and checks past emails for variances.",
        when: "Runs automatically",
      },
      {
        name: "Exception sign-off",
        desc: "Sends any price or quantity variance to Finance in Slack with the invoice and thread evidence.",
        when: "When variance > 5%",
        approval: true,
      },
      {
        name: "Weekly payment run",
        desc: "Groups approved bills by due date and prepares the payment batch in accounting for final sign-off.",
        when: "Every Friday · 09:00",
        approval: true,
      },
    ],
  },
  {
    name: "Order to cash",
    sub: "From emailed customer order to matched payment",
    starts: "Starts on: new order email + daily 08:00",
    steps: [
      {
        name: "Order intake",
        desc: "Extracts items from emailed PDFs or WhatsApp messages and maps customer wording to your SKUs.",
        when: "When order arrives",
      },
      {
        name: "Stock and price check",
        desc: "Checks live inventory, customer contract pricing, and credit limits before fulfillment.",
        when: "Runs automatically",
      },
      {
        name: "Draft ERP order",
        desc: "Creates the draft sales order and asks Sales in Slack before confirming backordered lines.",
        when: "When approved",
        approval: true,
      },
      {
        name: "Remittance and reminders",
        desc: "Matches payment references to open invoices and drafts overdue reminders for account owners.",
        when: "Daily · 08:00",
      },
    ],
  },
  {
    name: "Record to report",
    sub: "From bank feeds to month-end variance notes",
    starts: "Starts on: every Monday 07:30 + month start",
    steps: [
      {
        name: "Transaction coding",
        desc: "Categorizes card and bank lines against each client's chart of accounts and prior entries.",
        when: "Every Monday · 07:30",
      },
      {
        name: "Ledger reconciliation",
        desc: "Matches statements to ledger entries and lists unmatched items or duplicate charges.",
        when: "Runs automatically",
      },
      {
        name: "Missing receipt chase",
        desc: "Drafts short Slack or email nudges for team members with unattached receipts.",
        when: "Before sending",
        approval: true,
      },
      {
        name: "Month-end brief",
        desc: "Summarizes budget variances and open exceptions for the accountant to review.",
        when: "First day of month",
      },
    ],
  },
  {
    name: "Lead to order",
    sub: "From new inbound lead to clean CRM and follow-up",
    starts: "Starts on: new CRM lead + Monday 08:30",
    steps: [
      {
        name: "Account research",
        desc: "Gathers company profile, tech stack, and prior touchpoints when a lead enters HubSpot or Attio.",
        when: "When lead enters CRM",
      },
      {
        name: "Call-to-CRM update",
        desc: "Reads discovery call notes, fills qualification fields, and logs next steps automatically.",
        when: "After each call",
      },
      {
        name: "Follow-up draft",
        desc: "Drafts a personal follow-up referencing the call and queues it for rep sign-off in Slack.",
        when: "Waits for rep",
        approval: true,
      },
      {
        name: "Pipeline health brief",
        desc: "Flags stalled deals and overdue follow-ups in the sales channel at the start of the week.",
        when: "Every Monday · 08:30",
      },
    ],
  },
  {
    name: "Issue to resolution",
    sub: "From incoming support ticket to verified answer or escalation",
    starts: "Starts on: new support ticket + daily 08:00",
    steps: [
      {
        name: "Ticket triage",
        desc: "Classifies incoming tickets against internal docs, recent incidents, and customer tier.",
        when: "When ticket opens",
      },
      {
        name: "Account lookup",
        desc: "Checks order status, billing history, and recent workspace errors before drafting a reply.",
        when: "Runs automatically",
      },
      {
        name: "Reply or refund",
        desc: "Drafts the customer response and pauses for agent approval on refunds or escalations.",
        when: "Before sending",
        approval: true,
      },
      {
        name: "Recurring bug digest",
        desc: "Groups repeat issues from the last 24 hours and opens a summary for engineering.",
        when: "Daily · 08:00",
      },
    ],
  },
];

/* ── why agentic: rule-based flow against the Agenta automation ── */

/** A step of a flow. `stop` = where the rule-based flow stops, `ghost` = manual work after it,
 * `ask` = a person approves, `done` = the job is finished. */
export interface FlowStep {
  title: string;
  sub: string;
  tone?: "stop" | "ghost" | "ask" | "done";
}

export interface FlowExample {
  tab: string;
  rule: { status: string; steps: FlowStep[] };
  agent: { status: string; steps: FlowStep[] };
}

export const FLOW_EXAMPLES: FlowExample[] = [
  {
    tab: "Supplier invoice",
    rule: {
      status: "Stops halfway",
      steps: [
        { title: "1. PDF arrives", sub: "New vendor layout" },
        { title: "2. Fixed OCR", sub: "Expects PO on page 1" },
        { title: "3. Stopped", sub: "PO field missing", tone: "stop" },
        {
          title: "4. Manual cleanup",
          sub: "Finance hunts emails",
          tone: "ghost",
        },
      ],
    },
    agent: {
      status: "Finishes end to end",
      steps: [
        { title: "1. PDF arrives", sub: "Any supplier layout" },
        {
          title: "2. Check PO & emails",
          sub: "Verifies math, finds $420 note",
        },
        {
          title: "3. Finance approves",
          sub: "One click in Slack",
          tone: "ask",
        },
        { title: "4. Posted to Xero", sub: "Coded and logged", tone: "done" },
      ],
    },
  },
  {
    tab: "Customer order",
    rule: {
      status: "Stops halfway",
      steps: [
        { title: "1. Order emailed", sub: "PDF + quantity edit" },
        { title: "2. Form parser", sub: "Needs exact form fields" },
        { title: "3. Stopped", sub: "Backordered SKU missed", tone: "stop" },
        {
          title: "4. Manual re-entry",
          sub: "Ops fixes ERP order",
          tone: "ghost",
        },
      ],
    },
    agent: {
      status: "Finishes end to end",
      steps: [
        { title: "1. Order emailed", sub: "PDF or WhatsApp text" },
        { title: "2. Stock & price check", sub: "Maps SKUs, flags backorder" },
        {
          title: "3. Sales approves",
          sub: "Reviews substitute item",
          tone: "ask",
        },
        {
          title: "4. Drafted in ERP",
          sub: "Confirmation queued",
          tone: "done",
        },
      ],
    },
  },
  {
    tab: "Inbound lead",
    rule: {
      status: "Generic output",
      steps: [
        { title: "1. Form submitted", sub: "Name and company only" },
        { title: "2. Copy fields", sub: "No research or history" },
        {
          title: "3. Canned email",
          sub: "Ignores past call notes",
          tone: "stop",
        },
        {
          title: "4. Manual prep",
          sub: "Rep researches anyway",
          tone: "ghost",
        },
      ],
    },
    agent: {
      status: "Finishes end to end",
      steps: [
        { title: "1. Lead arrives", sub: "Form or inbox inquiry" },
        { title: "2. Research & CRM", sub: "Checks stack and past deals" },
        {
          title: "3. Rep approves",
          sub: "Reviews draft in Slack",
          tone: "ask",
        },
        {
          title: "4. Personal reply sent",
          sub: "CRM updated cleanly",
          tone: "done",
        },
      ],
    },
  },
];

/* ── FAQ ──────────────────────────────────────────────────────── */

export const AUTOMATION_FAQS: { question: string; answer: string }[] = [
  {
    question: "How is Agenta different from n8n, Make, or Zapier?",
    answer:
      "Rule-based tools ask you to wire every branch, parser, and fallback as nodes and JSON expressions. Agenta runs agentic automations driven by plain-English instructions, skills, and code steps, so workflows handle messy inputs without breaking. You also get our AI Builder to create and maintain them, built-in tracing and model comparison, human approvals, and MIT open-source self-hosting.",
  },
  {
    question: "Can I mix deterministic steps with AI agents in one automation?",
    answer:
      "Yes. Agents run in isolated sandboxes where they execute deterministic code steps for exact math, validation, or formatting alongside AI judgment for unstructured documents and decisions. Native deterministic workflow blocks are also on our roadmap.",
  },
  {
    question: "How do I view and control model costs on automations?",
    answer:
      "Every run is traced automatically with input, output, and cache tokens plus cost per turn. Analytics tracks spend, runs, and failure reasons per agent. Our AI Builder can test a cheaper model on recent runs side by side before you switch. You can also bring API keys, self-hosted models, or Claude and ChatGPT subscriptions.",
  },
  {
    question:
      "What happens when an automation fails or hits an action that needs approval?",
    answer:
      "Transient failures retry automatically, and duplicate events are dropped. If a run still fails, Agenta keeps the full conversation and trace, flags the automation in the app with the failure reason, and lets our AI Builder inspect the trace and propose a fix for your approval. Out-of-app email or Slack failure alerts are not built yet. When a run hits an action set to Ask, it pauses until a person approves or denies it.",
  },
  {
    question: "Can I use my Claude or ChatGPT subscription for automations?",
    answer:
      "Yes. Connect your ChatGPT subscription (on Cloud, and self-hosted where the Codex harness can run) or your Claude Pro or Max subscription (on Cloud and self-hosted) so automations run without paying model token markups. You can also connect API keys from 13+ providers, AWS Bedrock, Google Vertex AI, Azure OpenAI, or self-hosted models.",
  },
  {
    question: "Can I self-host automations on our servers or a client's?",
    answer:
      "Yes. Agenta is open source under the MIT license and deploys with Docker Compose or Helm. Scheduled automations work out of the box on self-hosted installs. Connected-app event triggers use a Composio API key (a free tier is available).",
  },
];
