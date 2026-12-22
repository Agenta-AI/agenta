import type {AgentTemplateExportPreviewResult} from "@agenta/entities/workflow"

/** One export preview with every section, a possible secret in each place and some unselectable files. Shared by the unit tests and the stories. */
export const exportPreviewFixture = (): AgentTemplateExportPreviewResult => ({
    metadata: {
        key: "seo-assistant",
        name: "SEO assistant",
        version: "1.0.0",
        description: "Plans and reviews SEO articles.",
    },
    contents: {
        instructions: {
            content: "You plan SEO articles.\nKeep a calm tone.\nUse sk-proj-abc123 for search.",
            size: 72,
            is_included_by_default: true,
        },
        skills: [
            {
                name: "article-brief",
                description: "Writes a brief.",
                file_count: 2,
                size: 2048,
                is_included_by_default: true,
            },
            {
                name: "style-check",
                description: "Checks style.",
                file_count: 1,
                size: 512,
                is_included_by_default: true,
            },
        ],
        connections: [
            {
                key: "article-docs",
                required: true,
                purpose: "Reads the article docs.",
                options: [
                    {kind: "gateway", provider: "composio", integration: "notion"},
                    {kind: "mcp", server: "docs-mcp"},
                ],
                permissions: {default: "ask", tools: {}},
                setup_notes: null,
                is_included_by_default: true,
            },
        ],
        mcp_servers: [
            {
                name: "docs-mcp",
                url: "https://docs.example.com/mcp",
                transport: "streamable-http",
                is_included_by_default: true,
            },
        ],
        automations: [
            {
                key: "weekly-plan",
                name: "Weekly plan",
                required: false,
                trigger_type: "schedule",
                summary: "Every Monday at 09:00",
                inputs_fields: null,
                setup_notes: null,
                is_included_by_default: true,
            },
        ],
        agent_files: [
            {
                path: ".tools",
                is_folder: true,
                size: 0,
                is_selectable: false,
                reason: "Internal tools folder.",
                digest: null,
            },
            {
                path: "guides",
                is_folder: true,
                size: 0,
                is_selectable: true,
                reason: null,
                digest: null,
            },
            {
                path: "guides/style-guide.md",
                is_folder: false,
                size: 4120,
                is_selectable: true,
                reason: null,
                digest: "sha256:guides/style-guide.md",
            },
            {
                path: "guides/tone.md",
                is_folder: false,
                size: 900,
                is_selectable: true,
                reason: null,
                digest: "sha256:guides/tone.md",
            },
            {
                path: "guides/logo.png",
                is_folder: false,
                size: 2000,
                is_selectable: false,
                reason: "Binary or non-UTF-8 file.",
                digest: null,
            },
            {
                path: "docs/AGENTS.md",
                is_folder: false,
                size: 300,
                is_selectable: true,
                reason: null,
                digest: "sha256:docs/AGENTS.md",
            },
            {
                path: "reports/q1.pdf",
                is_folder: false,
                size: 2400000,
                is_selectable: false,
                reason: "Larger than the 1 MiB per-file limit.",
                digest: null,
            },
        ],
        is_agent_files_truncated: false,
    },
    excluded: [
        {kind: "runtime_setting", name: "llm", reason: "Runtime settings stay with the project."},
        {
            kind: "mcp_server",
            name: "firecrawl",
            reason: "Endpoint passes credentials or parameters in the URL, which template mcp.json cannot represent safely.",
        },
    ],
    possible_secrets: [
        {
            code: "openai_api_key",
            path: "ai.agenta/agents/seo-assistant/AGENTS.md",
            line: 3,
            excerpt: "sk-pro****",
            message: "Looks like an OpenAI API key.",
        },
        {
            code: "github_token",
            path: "skills/article-brief/SKILL.md",
            line: 10,
            excerpt: "ghp_ab****",
            message: "Looks like a GitHub token.",
        },
        {
            code: "slack_token",
            path: "ai.agenta/agents/seo-assistant/files/docs/AGENTS.md",
            line: 1,
            excerpt: "xoxb-1****",
            message: "Looks like a Slack token.",
        },
        {
            code: "aws_access_key",
            path: "mcp.json",
            line: 4,
            excerpt: "AKIAAB****",
            message: "Looks like an AWS access key.",
        },
    ],
    is_scan_incomplete: true,
    possible_secrets_note:
        "Some agent files were not scanned because the preview read limit was reached.",
    content_digest: "sha256:content",
    limits: {
        max_files: 256,
        max_file_bytes: 1048576,
        max_total_bytes: 10485760,
        max_archive_bytes: 5242880,
    },
})
