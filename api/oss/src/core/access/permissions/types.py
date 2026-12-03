from enum import Enum


class DefaultRole(str, Enum):
    """Code-default role catalog (the roles Agenta ships with).

    Used at all three scopes (organization / workspace / project) to seed the
    default role catalog and their permission mappings. Env overrides
    (`AGENTA_ACCESS_ROLES`) may add or customize roles on top of these.

    The minimal subset that must always exist in every scope is `RequiredRole`.
    """

    OWNER = "owner"
    ADMIN = "admin"
    MEMBER = "member"
    DEVELOPER = "developer"
    EDITOR = "editor"
    ANNOTATOR = "annotator"
    VIEWER = "viewer"

    @classmethod
    def is_valid_role(cls, role: str) -> bool:
        return role.upper() in list(DefaultRole.__members__.keys())

    @classmethod
    def get_description(cls, role):
        descriptions = {
            cls.OWNER: "Can fully manage the workspace, including adding and removing members.",
            cls.ADMIN: "Can manage workspace settings, members and billing but cannot delete the workspace.",
            cls.MEMBER: "Can use and build agents, chats and automations, but cannot read traces, analytics or evaluations.",
            cls.DEVELOPER: "Can deploy, export, and manage environments.",
            cls.EDITOR: "Can edit prompts, testsets, evaluators, and workflows.",
            cls.ANNOTATOR: "Can run evaluations and annotate traces.",
            cls.VIEWER: "Can view the workspace content but cannot make changes.",
        }
        return descriptions.get(role, "Description not available, Role not found")


class RequiredRole(str, Enum):
    """Required role slugs per scope (the minimal guaranteed subset).

    `owner`, `admin`, `member` and `viewer` must exist in every scope (organization,
    workspace, project) — they are merged in by the access-controls builder
    regardless of `AGENTA_ACCESS_ROLES` content, so application code can depend
    on these slugs being valid in any scope.

    The rationale for the minimal set: `owner` is the single full-access owner,
    `admin` is full access that can be granted to many people, `member` is the
    floor role of plans without RBAC (it uses the product but reads no trace
    content), and `viewer` is minimal (read-only) access for many people, the floor
    role of plans with RBAC. Without `admin` in the minimal set, an env override
    could leave a scope with only owner + viewer — where no non-owner can actually
    do anything.

    Env overrides may customize the permissions of these roles or add
    additional roles, but cannot remove them.
    """

    OWNER = "owner"
    ADMIN = "admin"
    MEMBER = "member"
    VIEWER = "viewer"


class Permission(str, Enum):
    # App and variants
    VIEW_APPLICATIONS = "view_applications"
    EDIT_APPLICATIONS = "edit_application"

    # Service
    RUN_SERVICE = "run_service"

    # Webhooks
    VIEW_WEBHOOKS = "view_webhooks"
    EDIT_WEBHOOKS = "edit_webhooks"

    # Vault Secret
    VIEW_SECRET = "view_secret"
    EDIT_SECRET = "edit_secret"

    # Tracing/Spans
    VIEW_SPANS = "view_spans"
    EDIT_SPANS = "edit_spans"

    # Folders
    VIEW_FOLDERS = "view_folders"
    EDIT_FOLDERS = "edit_folders"

    # API Keys: the caller's own personal keys
    VIEW_API_KEYS = "view_api_keys"
    EDIT_API_KEYS = "edit_api_keys"

    # Service accounts and their keys
    VIEW_SERVICE_ACCOUNTS = "view_service_accounts"
    EDIT_SERVICE_ACCOUNTS = "edit_service_accounts"

    # Workspace
    VIEW_WORKSPACE = "view_workspace"
    EDIT_WORKSPACE = "edit_workspace"
    CREATE_WORKSPACE = "create_workspace"
    DELETE_WORKSPACE = "delete_workspace"
    MODIFY_USER_ROLES = "modify_user_roles"
    ADD_USER_TO_WORKSPACE = "add_new_user_to_workspace"

    # Organization
    EDIT_ORGANIZATION = "edit_organization"
    DELETE_ORGANIZATION = "delete_organization"
    ADD_USER_TO_ORGANIZATION = "add_new_user_to_organization"

    # User Profile
    RESET_PASSWORD = "reset_password"

    # Billing (Plans, Subscriptions, Usage, etc)
    VIEW_BILLING = "view_billing"
    EDIT_BILLING = "edit_billing"

    # Workflows
    VIEW_WORKFLOWS = "view_workflows"
    EDIT_WORKFLOWS = "edit_workflows"
    RUN_WORKFLOWS = "run_workflows"

    # Evaluators
    VIEW_EVALUATORS = "view_evaluators"
    EDIT_EVALUATORS = "edit_evaluators"

    # Environments
    VIEW_ENVIRONMENTS = "view_environments"
    EDIT_ENVIRONMENTS = "edit_environments"
    DEPLOY_ENVIRONMENTS = "deploy_environments"

    # Queries
    VIEW_QUERIES = "view_queries"
    EDIT_QUERIES = "edit_queries"

    # Testsets
    VIEW_TESTSETS = "view_testsets"
    EDIT_TESTSETS = "edit_testsets"

    # Annotations
    VIEW_ANNOTATIONS = "view_annotations"
    EDIT_ANNOTATIONS = "edit_annotations"

    # Invocations
    VIEW_INVOCATIONS = "view_invocations"
    EDIT_INVOCATIONS = "edit_invocations"

    # Evaluations
    VIEW_EVALUATION_RUNS = "view_evaluation_runs"
    EDIT_EVALUATION_RUNS = "edit_evaluation_runs"

    VIEW_EVALUATION_SCENARIOS = "view_evaluation_scenarios"
    EDIT_EVALUATION_SCENARIOS = "edit_evaluation_scenarios"

    VIEW_EVALUATION_RESULTS = "view_evaluation_results"
    EDIT_EVALUATION_RESULTS = "edit_evaluation_results"

    VIEW_EVALUATION_METRICS = "view_evaluation_metrics"
    EDIT_EVALUATION_METRICS = "edit_evaluation_metrics"

    VIEW_EVALUATION_QUEUES = "view_evaluation_queues"
    EDIT_EVALUATION_QUEUES = "edit_evaluation_queues"

    # Events
    VIEW_EVENTS = "view_events"

    # Tools
    VIEW_TOOLS = "view_tools"
    EDIT_TOOLS = "edit_tools"
    RUN_TOOLS = "run_tools"

    # Triggers
    VIEW_TRIGGERS = "view_triggers"
    EDIT_TRIGGERS = "edit_triggers"
    RUN_TRIGGERS = "run_triggers"

    # Sessions
    VIEW_SESSIONS = "view_sessions"
    EDIT_SESSIONS = "edit_sessions"
    RUN_SESSIONS = "run_sessions"

    # Sharing: take the ownership of an agent that has no active owner
    MANAGE_AGENT_OWNERSHIP = "manage_agent_ownership"

    # Mounts
    VIEW_MOUNTS = "view_mounts"
    EDIT_MOUNTS = "edit_mounts"
    USE_MOUNTS = "use_mounts"

    # Channels
    VIEW_CHANNELS = "view_channels"
    EDIT_CHANNELS = "edit_channels"
    RUN_CHANNELS = "run_channels"

    # Gateway: LLM endpoints
    VIEW_LLM_ENDPOINTS = "view_llm_endpoints"
    EDIT_LLM_ENDPOINTS = "edit_llm_endpoints"
    USE_LLM_ENDPOINTS = "use_llm_endpoints"

    # Gateway: MCP endpoints
    VIEW_MCP_ENDPOINTS = "view_mcp_endpoints"
    EDIT_MCP_ENDPOINTS = "edit_mcp_endpoints"
    USE_MCP_ENDPOINTS = "use_mcp_endpoints"

    @classmethod
    def default_permissions(cls, role):
        VIEWER_PERMISSIONS = [
            cls.VIEW_APPLICATIONS,
            cls.VIEW_SECRET,
            cls.VIEW_WEBHOOKS,
            cls.RUN_SERVICE,
            cls.VIEW_BILLING,
            cls.VIEW_WORKFLOWS,
            cls.VIEW_SESSIONS,
            cls.VIEW_EVALUATORS,
            cls.VIEW_QUERIES,
            cls.VIEW_TESTSETS,
            cls.VIEW_ANNOTATIONS,
            cls.VIEW_INVOCATIONS,
            cls.VIEW_SPANS,
            cls.VIEW_FOLDERS,
            cls.VIEW_ENVIRONMENTS,
            cls.VIEW_EVALUATION_RUNS,
            cls.VIEW_EVALUATION_SCENARIOS,
            cls.VIEW_EVALUATION_RESULTS,
            cls.VIEW_EVALUATION_METRICS,
            cls.VIEW_EVALUATION_QUEUES,
            cls.VIEW_TOOLS,
            cls.VIEW_TRIGGERS,
            cls.VIEW_MOUNTS,
            cls.VIEW_CHANNELS,
            cls.VIEW_LLM_ENDPOINTS,
            cls.VIEW_MCP_ENDPOINTS,
            cls.VIEW_API_KEYS,
            cls.EDIT_API_KEYS,
            cls.VIEW_SERVICE_ACCOUNTS,
        ]
        ANNOTATOR_PERMISSIONS = VIEWER_PERMISSIONS + [
            cls.EDIT_ANNOTATIONS,
            cls.EDIT_EVALUATION_RUNS,
            cls.EDIT_EVALUATION_SCENARIOS,
            cls.EDIT_EVALUATION_RESULTS,
            cls.EDIT_EVALUATION_METRICS,
            cls.EDIT_EVALUATION_QUEUES,
            cls.EDIT_SPANS,
            cls.RUN_TOOLS,
            cls.RUN_TRIGGERS,
            cls.USE_LLM_ENDPOINTS,
            cls.USE_MCP_ENDPOINTS,
        ]
        EDITOR_PERMISSIONS = ANNOTATOR_PERMISSIONS + [
            cls.EDIT_APPLICATIONS,
            cls.EDIT_WEBHOOKS,
            cls.EDIT_SECRET,
            cls.EDIT_FOLDERS,
            cls.EDIT_WORKFLOWS,
            cls.RUN_WORKFLOWS,
            cls.EDIT_SESSIONS,
            cls.RUN_SESSIONS,
            cls.EDIT_MOUNTS,
            cls.USE_MOUNTS,
            cls.EDIT_EVALUATORS,
            cls.EDIT_QUERIES,
            cls.EDIT_TESTSETS,
            cls.EDIT_INVOCATIONS,
            cls.EDIT_TOOLS,
            cls.EDIT_TRIGGERS,
            cls.EDIT_CHANNELS,
            cls.RUN_CHANNELS,
            cls.EDIT_LLM_ENDPOINTS,
            cls.EDIT_MCP_ENDPOINTS,
        ]
        DEVELOPER_PERMISSIONS = EDITOR_PERMISSIONS + [
            cls.DEPLOY_ENVIRONMENTS,
            cls.EDIT_ENVIRONMENTS,
            cls.VIEW_EVENTS,
        ]
        ADMIN_PERMISSIONS = DEVELOPER_PERMISSIONS + [
            cls.EDIT_WORKSPACE,
            cls.CREATE_WORKSPACE,
            cls.MODIFY_USER_ROLES,
            cls.ADD_USER_TO_WORKSPACE,
            cls.RESET_PASSWORD,
            cls.VIEW_WORKSPACE,
            cls.MANAGE_AGENT_OWNERSHIP,
            cls.EDIT_BILLING,
            cls.EDIT_SERVICE_ACCOUNTS,
        ]
        # A member uses the product but reads no trace content: no spans or analytics,
        # no invocation or annotation by trace id, and no evaluation, which can copy
        # trace content into its results. `EDIT_SPANS` stays, because a member's runs
        # export their spans with the member's credential.
        MEMBER_EXCLUDED = {
            cls.VIEW_SPANS,
            cls.VIEW_INVOCATIONS,
            cls.EDIT_INVOCATIONS,
            cls.VIEW_ANNOTATIONS,
            cls.EDIT_ANNOTATIONS,
            cls.VIEW_EVALUATION_RUNS,
            cls.EDIT_EVALUATION_RUNS,
            cls.VIEW_EVALUATION_SCENARIOS,
            cls.EDIT_EVALUATION_SCENARIOS,
            cls.VIEW_EVALUATION_RESULTS,
            cls.EDIT_EVALUATION_RESULTS,
            cls.VIEW_EVALUATION_METRICS,
            cls.EDIT_EVALUATION_METRICS,
            cls.VIEW_EVALUATION_QUEUES,
            cls.EDIT_EVALUATION_QUEUES,
        }
        # A member also creates and renames projects, so a member can set up a project
        # of their own. Deleting a project stays with the owner.
        MEMBER_PERMISSIONS = [
            p for p in DEVELOPER_PERMISSIONS if p not in MEMBER_EXCLUDED
        ] + [cls.CREATE_WORKSPACE, cls.EDIT_WORKSPACE]
        defaults = {
            DefaultRole.OWNER: [p for p in cls],
            DefaultRole.ADMIN: ADMIN_PERMISSIONS,
            DefaultRole.MEMBER: MEMBER_PERMISSIONS,
            DefaultRole.DEVELOPER: DEVELOPER_PERMISSIONS,
            DefaultRole.EDITOR: EDITOR_PERMISSIONS,
            DefaultRole.ANNOTATOR: ANNOTATOR_PERMISSIONS,
            DefaultRole.VIEWER: VIEWER_PERMISSIONS,
        }

        return defaults.get(role, [])
