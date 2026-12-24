// Content of the Agent orchestration product page (/product/orchestration).

export const START_FREE = "https://cloud.agenta.ai/";
export const SELF_HOST = "/product/self-host";

export const ORCHESTRATION_FAQS: { question: string; answer: string }[] = [
  {
    question:
      "Why not roll out personal agents like Hermes or OpenClaw across the company?",
    answer:
      "Personal agents are built for one person on one dedicated computer with its own keys and files. Running a company on agents requires shared context through volumes, one access policy across teams, human approvals, and serverless sandboxes that stop when work is done.",
  },
  {
    question: "Can we self-host Agenta on-premise for free?",
    answer:
      "Yes. Agenta is MIT open source and free to self-host with Docker Compose or Helm, connected to your S3-compatible storage and model providers. Teams needing multiple workspaces, custom roles, in-app SSO, audit logs, and an SLA can add Self-Hosted Enterprise. On Agenta Cloud, we are SOC 2 Type II certified with EU and US hosting.",
  },
  {
    question: "Are we locked into one agent harness or model provider?",
    answer:
      "No. Agenta runs Claude Code, Codex, and Pi in the same workspace, and each agent in a crew picks its own model. Connect API keys from OpenAI, Anthropic, Google, AWS Bedrock, Azure OpenAI, Google Vertex, or self-hosted endpoints.",
  },
  {
    question: "Can one agent approve another agent's action?",
    answer:
      "No. Messages between agents are plain text and can never carry an approval. Whenever an agent reaches a sensitive action, execution pauses and asks a person directly, showing which session requested it.",
  },
  {
    question: "How does Agenta prevent runaway multi-agent loops?",
    answer:
      "Every session enforces strict concurrency and depth limits by default: up to 5 running child sessions at a time, 3 levels deep, with message caps per child. Self-hosted deployments can tune these limits to match internal policy.",
  },
  {
    question: "How do multi-agent crews reduce token costs?",
    answer:
      "Instead of pointing one expensive frontier model at every step, you split the job across specialists. A fast model plans, routes, and runs checks while a frontier model handles only the complex reasoning steps, and every child session's token cost appears in its trace.",
  },
];
