/**
 * Per-resource Fern client accessors.
 *
 * Each accessor imports a single resource client via the `@agentaai/api-client`
 * `./resources/*` subpath and lazily constructs a host-pinned singleton. Because
 * this module never references the monolithic `AgentaApiClient`, a consumer that
 * imports only `getTracesClient` pulls just the traces client (+ shared core),
 * not all 27 resource clients. Resource clients self-normalize auth in their own
 * constructors, so they are equivalent to `getAgentaSdkClient().traces` etc.
 */
import {AccessClient} from "@agentaai/api-client/resources/access"
import {AccountChoicesClient} from "@agentaai/api-client/resources/accountChoices"
import {ApplicationsClient} from "@agentaai/api-client/resources/applications"
import {ApprovalChoicesClient} from "@agentaai/api-client/resources/approvalChoices"
import {ChannelsClient} from "@agentaai/api-client/resources/channels"
import {EvaluationsClient} from "@agentaai/api-client/resources/evaluations"
import {EventsClient} from "@agentaai/api-client/resources/events"
import {FoldersClient} from "@agentaai/api-client/resources/folders"
import {GatewayClient} from "@agentaai/api-client/resources/gateway"
import {GatewayMcpClient} from "@agentaai/api-client/resources/gatewayMcp"
import {KeysClient} from "@agentaai/api-client/resources/keys"
import {MountsClient} from "@agentaai/api-client/resources/mounts"
import {OrganizationsClient} from "@agentaai/api-client/resources/organizations"
import {ProjectsClient} from "@agentaai/api-client/resources/projects"
import {QueriesClient} from "@agentaai/api-client/resources/queries"
import {SecretsClient} from "@agentaai/api-client/resources/secrets"
import {ServiceAccountsClient} from "@agentaai/api-client/resources/serviceAccounts"
import {SessionsClient} from "@agentaai/api-client/resources/sessions"
import {SharingClient} from "@agentaai/api-client/resources/sharing"
import {SkillsClient} from "@agentaai/api-client/resources/skills"
import {TestsetsClient} from "@agentaai/api-client/resources/testsets"
import {ToolsClient} from "@agentaai/api-client/resources/tools"
import {TracesClient} from "@agentaai/api-client/resources/traces"
import {TriggersClient} from "@agentaai/api-client/resources/triggers"
import {UsersClient} from "@agentaai/api-client/resources/users"
import {WebhooksClient} from "@agentaai/api-client/resources/webhooks"
import {WorkflowsClient} from "@agentaai/api-client/resources/workflows"

import {buildClientOptions, withLowPriorityFetch} from "./config"

let _skills: SkillsClient | undefined
export function getSkillsClient(): SkillsClient {
    return (_skills ??= new SkillsClient(buildClientOptions()))
}

let _access: AccessClient | undefined
export function getAccessClient(): AccessClient {
    return (_access ??= new AccessClient(buildClientOptions()))
}

let _applications: ApplicationsClient | undefined
export function getApplicationsClient(): ApplicationsClient {
    return (_applications ??= new ApplicationsClient(buildClientOptions()))
}

let _traces: TracesClient | undefined
export function getTracesClient(): TracesClient {
    return (_traces ??= new TracesClient(buildClientOptions()))
}

let _tracesLowPriority: TracesClient | undefined
/** Same host/auth as `getTracesClient`, but requests carry `priority: "low"` —
 * for background hydration that must yield to render-critical traffic. */
export function getLowPriorityTracesClient(): TracesClient {
    return (_tracesLowPriority ??= new TracesClient(withLowPriorityFetch(buildClientOptions())))
}

let _tools: ToolsClient | undefined
export function getToolsClient(): ToolsClient {
    return (_tools ??= new ToolsClient(buildClientOptions()))
}

let _toolsLowPriority: ToolsClient | undefined
/** Same host/auth as `getToolsClient`, but requests carry `priority: "low"` — for secondary
 * playground data (connections/catalog) that must yield to render-critical traffic. */
export function getLowPriorityToolsClient(): ToolsClient {
    return (_toolsLowPriority ??= new ToolsClient(withLowPriorityFetch(buildClientOptions())))
}

let _secrets: SecretsClient | undefined
export function getSecretsClient(): SecretsClient {
    return (_secrets ??= new SecretsClient(buildClientOptions()))
}

let _keys: KeysClient | undefined
export function getKeysClient(): KeysClient {
    return (_keys ??= new KeysClient(buildClientOptions()))
}

let _serviceAccounts: ServiceAccountsClient | undefined
export function getServiceAccountsClient(): ServiceAccountsClient {
    return (_serviceAccounts ??= new ServiceAccountsClient(buildClientOptions()))
}

let _users: UsersClient | undefined
export function getUsersClient(): UsersClient {
    return (_users ??= new UsersClient(buildClientOptions()))
}

let _webhooks: WebhooksClient | undefined
export function getWebhooksClient(): WebhooksClient {
    return (_webhooks ??= new WebhooksClient(buildClientOptions()))
}

let _folders: FoldersClient | undefined
export function getFoldersClient(): FoldersClient {
    return (_folders ??= new FoldersClient(buildClientOptions()))
}

let _workflows: WorkflowsClient | undefined
export function getWorkflowsClient(): WorkflowsClient {
    return (_workflows ??= new WorkflowsClient(buildClientOptions()))
}

let _workflowsLowPriority: WorkflowsClient | undefined
/** Same host/auth as `getWorkflowsClient`, but requests carry `priority: "low"` — for secondary
 * playground data (e.g. the build-kit overlay) that must yield to render-critical traffic. */
export function getLowPriorityWorkflowsClient(): WorkflowsClient {
    return (_workflowsLowPriority ??= new WorkflowsClient(
        withLowPriorityFetch(buildClientOptions()),
    ))
}

let _testsets: TestsetsClient | undefined
export function getTestsetsClient(): TestsetsClient {
    return (_testsets ??= new TestsetsClient(buildClientOptions()))
}

let _events: EventsClient | undefined
export function getEventsClient(): EventsClient {
    return (_events ??= new EventsClient(buildClientOptions()))
}

let _evaluations: EvaluationsClient | undefined
export function getEvaluationsClient(): EvaluationsClient {
    return (_evaluations ??= new EvaluationsClient(buildClientOptions()))
}

let _queries: QueriesClient | undefined
export function getQueriesClient(): QueriesClient {
    return (_queries ??= new QueriesClient(buildClientOptions()))
}

let _sessions: SessionsClient | undefined
export function getSessionsClient(): SessionsClient {
    return (_sessions ??= new SessionsClient(buildClientOptions()))
}

let _triggers: TriggersClient | undefined
export function getTriggersClient(): TriggersClient {
    return (_triggers ??= new TriggersClient(buildClientOptions()))
}

let _sessionsLowPriority: SessionsClient | undefined
/** Same host/auth as `getSessionsClient`, but requests carry `priority: "low"` — for secondary
 * session reads (record-replay hydration, liveness polling) that must yield to the live
 * conversation stream. */
export function getLowPrioritySessionsClient(): SessionsClient {
    return (_sessionsLowPriority ??= new SessionsClient(withLowPriorityFetch(buildClientOptions())))
}

let _organizations: OrganizationsClient | undefined
export function getOrganizationsClient(): OrganizationsClient {
    return (_organizations ??= new OrganizationsClient(buildClientOptions()))
}

let _projects: ProjectsClient | undefined
export function getProjectsClient(): ProjectsClient {
    return (_projects ??= new ProjectsClient(buildClientOptions()))
}

let _mounts: MountsClient | undefined
export function getMountsClient(): MountsClient {
    return (_mounts ??= new MountsClient(buildClientOptions()))
}

let _mountsLowPriority: MountsClient | undefined
/** Same host/auth as `getMountsClient`, but requests carry `priority: "low"` — for the
 * background mount file listing that must yield to render-critical traffic. */
export function getLowPriorityMountsClient(): MountsClient {
    return (_mountsLowPriority ??= new MountsClient(withLowPriorityFetch(buildClientOptions())))
}

let _channels: ChannelsClient | undefined
export function getChannelsClient(): ChannelsClient {
    return (_channels ??= new ChannelsClient(buildClientOptions()))
}

let _sharing: SharingClient | undefined
export function getSharingClient(): SharingClient {
    return (_sharing ??= new SharingClient(buildClientOptions()))
}

let _accountChoices: AccountChoicesClient | undefined
export function getAccountChoicesClient(): AccountChoicesClient {
    return (_accountChoices ??= new AccountChoicesClient(buildClientOptions()))
}

let _gateway: GatewayClient | undefined
export function getGatewayClient(): GatewayClient {
    return (_gateway ??= new GatewayClient(buildClientOptions()))
}

let _approvalChoices: ApprovalChoicesClient | undefined
export function getApprovalChoicesClient(): ApprovalChoicesClient {
    return (_approvalChoices ??= new ApprovalChoicesClient(buildClientOptions()))
}

let _gatewayMcp: GatewayMcpClient | undefined
export function getGatewayMcpClient(): GatewayMcpClient {
    return (_gatewayMcp ??= new GatewayMcpClient(buildClientOptions()))
}
