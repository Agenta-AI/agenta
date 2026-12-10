// Content of the Security and governance product page (/product/security).

export const START_FREE = "https://cloud.agenta.ai/";
export const TRUST_CENTER = "https://trustcenter.agenta.ai/";

export interface HeroStage {
  id: string;
  title: string;
  sub: string;
}

export const HERO_STAGES: HeroStage[] = [
  { id: "actions", title: "Action control", sub: "Allow, ask, or deny" },
  { id: "access", title: "User-scoped access", sub: "Private or shared" },
  { id: "audit", title: "Audit and privacy", sub: "Full visibility" },
];

export const TRUST_STRIP = [
  [
    "SOC 2 Type II",
    "Audited security controls, with live reports in our Trust Center",
  ],
  [
    "Zero training",
    "Your data is never used to train models, and you bring your own keys",
  ],
  [
    "EU or US hosting",
    "GDPR ready with a signed DPA, encrypted at rest and in transit",
  ],
  ["MIT open source", "Inspect the code and self-host on your servers"],
] as const;

export const SECURITY_FAQS = [
  {
    question:
      "Can an agent access data or take actions a user is not allowed to?",
    answer:
      "No. You pick per connection whether an agent uses a shared team account or each user's own account, and every message runs with the sender's access. Per-tool rules let you allow, pause for approval, or block any action.",
  },
  {
    question: "How do approvals work in Slack, Teams, and scheduled runs?",
    answer:
      "When an agent hits an action set to Ask, the run pauses and posts an approval card with the exact details before anything runs. Teammates approve or deny in Agenta, Slack, Microsoft Teams, WhatsApp, Telegram, Discord, or your website embed, and the run picks up right where it paused.",
  },
  {
    question: "Does Agenta or the AI model train on our company data?",
    answer:
      "Agenta never sells your data or uses your prompts, chats, files, or traces to train AI models. Because you can bring your own API keys (OpenAI, Anthropic, Azure OpenAI, AWS Bedrock, Google Vertex) or self-hosted models, model traffic stays under your provider terms.",
  },
  {
    question: "Can the model or agent sandbox read our API keys?",
    answer:
      "Secrets are encrypted with AES-256 in the vault and stay out of prompts and agent files. On Agenta Cloud, sandboxes receive placeholders for model and MCP keys and the key is added only on requests to the target host, except for AWS Bedrock and Google Vertex credentials.",
  },
  {
    question: "What is included in open-source self-hosting vs. Enterprise?",
    answer:
      "MIT-licensed Agenta includes the full product on your servers: agents, approvals, channels, MCP gateway, secret vault, tracing, and environment-based SSO. A Self-Hosted Enterprise license adds multiple organizations, granular roles, in-app SSO per organization, domain verification, and the audit log.",
  },
  {
    question:
      "Which certifications and enterprise identity standards do you support today?",
    answer:
      "Agenta is SOC 2 Type II certified and GDPR ready with a signed DPA, offering EU (Frankfurt) and US (Ohio) Cloud regions plus OIDC single sign-on on Business and Enterprise. HIPAA certification and Cloud SAML/SCIM are on our roadmap; teams needing SAML today can configure it when self-hosting.",
  },
] as const;
