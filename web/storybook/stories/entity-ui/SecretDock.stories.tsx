import {DockStack, SecretDock, type SecretDockProps} from "@agenta/chat/dock"
import type {ClientToolMeta} from "@agenta/shared/clientTools"
import {Key} from "@phosphor-icons/react"
import type {Meta, StoryObj} from "@storybook/nextjs"
import type {ToolUIPart} from "ai"

import type {StoryScope} from "../../.storybook/decorators/withAgentaData"
import {variantNameCellQueries, workflowIds, workflowRevision} from "../../fixtures/workflow"

/** The secret dock in a one-dock stack, as the chat shows it. */
const SecretDockStory = (props: SecretDockProps) => (
    <div className="w-[560px]">
        <DockStack
            entries={[
                {
                    key: props.meta.toolCallId,
                    kind: "secret",
                    name: "GitHub token",
                    mark: <Key />,
                    status: "Needs a secret",
                    render: () => <SecretDock {...props} />,
                },
            ]}
        />
    </div>
)

const metaFor = (settled = false): ClientToolMeta => ({
    toolCallId: "secret-call-story",
    toolName: "request_secret",
    renderKind: "secret",
    state: settled ? "output-available" : "input-available",
    input: {
        name: "GitHub token",
        env_var: "GITHUB_TOKEN",
        reason: "Authenticate the requested repository operation",
    },
    output: settled
        ? {
              status: "configured",
              secret: {slug: "github-token"},
              env_var: "GITHUB_TOKEN",
              revision_id: "revision-committed",
          }
        : undefined,
    settled,
    part: {} as ToolUIPart,
})

const queries = (scope: StoryScope, attached = false) => {
    const ids = workflowIds(scope)
    const revision = workflowRevision(ids, {
        data: {
            parameters: {
                agent: {
                    sandbox: {
                        kind: "local",
                        credentials: attached
                            ? [
                                  {
                                      secret: {slug: "github-token"},
                                      binding: {type: "env", name: "GITHUB_TOKEN"},
                                  },
                              ]
                            : [],
                    },
                },
            },
        },
    })
    return [
        ...variantNameCellQueries(scope, {revision: () => revision}),
        [
            ["workflows", "artifact", ids.workflowId, scope.projectId],
            {...revision, name: "Repository assistant"},
        ] as [unknown[], unknown],
        [["vault", "secrets", "story-user", scope.projectId], []] as [unknown[], unknown],
    ]
}

const storyParameters = (attached = false) => ({
    agenta: {
        queries: (scope: StoryScope) => queries(scope, attached),
        args: (scope: StoryScope) => ({revisionId: workflowIds(scope).revisionId}),
    },
})

const baseArgs: SecretDockProps = {
    meta: metaFor(),
    revisionId: "replaced-by-story-scope",
    canEditSecrets: true,
    agentShared: false,
    onAdoptRevision: () => undefined,
    settle: () => undefined,
    openNewSecret: () => undefined,
    access: {kind: "can-answer"},
}

const meta = {
    title: "@agenta/chat/Dock/SecretDock",
    component: SecretDockStory,
    parameters: {layout: "centered", ...storyParameters()},
} satisfies Meta<typeof SecretDockStory>

export default meta
type Story = StoryObj<typeof meta>

/** k-enter: nothing saved yet, the value goes straight into the dock. */
export const Pending: Story = {args: baseArgs}

/** k-saved: the variable is attached, so Use secret resumes and Change value opens the field. */
export const ReadyToContinue: Story = {
    args: baseArgs,
    parameters: storyParameters(true),
}

/** k-rejected: the agent tried the saved value and it failed, so the dock asks for a new one. */
export const Rejected: Story = {
    args: {
        ...baseArgs,
        meta: {
            ...metaFor(),
            input: {...metaFor().input, reason: "GitHub refused it", rejected: true},
        },
    },
    parameters: storyParameters(true),
}

/** k-readonly: without edit_secret, a lock line and Skip only. */
export const ReadOnly: Story = {args: {...baseArgs, canEditSecrets: false}}

/** k-scope-project: the agent is shared, so a new secret defaults to Project. */
export const SharedAgent: Story = {args: {...baseArgs, agentShared: true}}

/** k-malformed: the request has no variable, so the dock closes on its own. */
export const Malformed: Story = {
    args: {...baseArgs, meta: {...metaFor(), input: {name: "Incomplete request"}}},
}
