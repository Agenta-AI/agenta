// Content of the Integrations product page (/product/integrations).

export const START_FREE = "https://cloud.agenta.ai/";
export const DOCS = "https://agenta.ai/docs/guides/add-an-mcp-server";

export interface CatalogApp {
  mark:
    | "gmail"
    | "slack"
    | "calendar"
    | "intercom"
    | "hubspot"
    | "salesforce"
    | "stripe"
    | "zendesk"
    | "github"
    | "linear"
    | "jira"
    | "gitlab"
    | "notion"
    | "confluence"
    | "airtable"
    | "asana";
  label: string;
  cat: "comms" | "crm" | "eng" | "docs";
}

export const CATALOG_APPS: CatalogApp[] = [
  { mark: "gmail", label: "Gmail", cat: "comms" },
  { mark: "slack", label: "Slack", cat: "comms" },
  { mark: "calendar", label: "Calendar", cat: "comms" },
  { mark: "intercom", label: "Intercom", cat: "comms" },
  { mark: "hubspot", label: "HubSpot", cat: "crm" },
  { mark: "salesforce", label: "Salesforce", cat: "crm" },
  { mark: "stripe", label: "Stripe", cat: "crm" },
  { mark: "zendesk", label: "Zendesk", cat: "crm" },
  { mark: "github", label: "GitHub", cat: "eng" },
  { mark: "linear", label: "Linear", cat: "eng" },
  { mark: "jira", label: "Jira", cat: "eng" },
  { mark: "gitlab", label: "GitLab", cat: "eng" },
  { mark: "notion", label: "Notion", cat: "docs" },
  { mark: "confluence", label: "Confluence", cat: "docs" },
  { mark: "airtable", label: "Airtable", cat: "docs" },
  { mark: "asana", label: "Asana", cat: "docs" },
];

export const CATALOG_TABS = [
  { id: "all", label: "All" },
  { id: "comms", label: "Email & chat" },
  { id: "crm", label: "CRM & billing" },
  { id: "eng", label: "Engineering" },
  { id: "docs", label: "Docs & ops" },
] as const;

export interface IntegrationFaq {
  question: string;
  answer: string;
  html?: string;
}

export const INTEGRATION_FAQS: IntegrationFaq[] = [
  {
    question:
      "Can I use self-hosted models or connect apps when self-hosting Agenta?",
    answer:
      "Yes. Point any agent at Ollama or any OpenAI-compatible or Anthropic-compatible endpoint. The MCP gateway is part of the MIT open source edition and is enabled by default when self-hosting. To use the 1,000+ app catalog and app triggers on a self-hosted install, add a Composio API key (a free tier is available).",
    html: 'Yes. Point any agent at Ollama or any OpenAI-compatible or Anthropic-compatible endpoint. The MCP gateway is part of the MIT open source edition and is enabled by default when self-hosting. To use the 1,000+ app catalog and app triggers on a self-hosted install, add a Composio API key (a free tier is available). See <a href="/product/self-host">Self-host</a>.',
  },
  {
    question: "Do you support local (stdio) MCP servers?",
    answer:
      "No. Agenta connects to remote MCP servers over HTTP. Any server you connect needs to be reachable over HTTP or HTTPS from your Agenta instance.",
  },
  {
    question:
      "Do I still pay Agenta credits when using my own API key or AI subscription?",
    answer:
      "Model calls cost zero Agenta credits when you use an API key or a ChatGPT subscription. You only pay credits for agent runtime. In our docs example, a research report run uses about 16 credits on included models and about 3 credits on your key or subscription. This works on every plan, including the free Hobby plan.",
  },
  {
    question:
      "Can two agents share one app or MCP connection with different permissions?",
    answer:
      "Yes. Permissions belong to each agent, not to the connection. Connect HubSpot or an internal MCP server once in your project, then give one agent read-only access and another write access with approval.",
  },
  {
    question: "What happens when an app or MCP login expires?",
    answer:
      "Settings marks the connection as expired, and the agent tells you right in the chat with a Reconnect button so you can sign in again and continue without losing the thread.",
  },
  {
    question:
      "How do personal accounts work in Slack or scheduled automations?",
    answer:
      "When a connection is set to each person's own account, teammates sign in inside the Agenta workspace and the agent acts with their permissions. Runs started from Slack or other messaging channels do not carry a personal login, so use a shared project connection for those. Scheduled automations use the login of the person who last saved them.",
  },
];
