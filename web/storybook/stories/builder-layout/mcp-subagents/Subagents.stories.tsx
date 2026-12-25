import {useEffect} from "react"

import {AgentPanelContext, type AgentPanelApi} from "@/features/agent-layout/agentPanelContext"
import {DrillInUIProvider} from "@agenta/entity-ui/drill-in"
import {useViewStack, ViewStackHost, type ViewTarget} from "@agenta/ui/view-stack"
import type {Meta, StoryObj} from "@storybook/nextjs"

// Imported from source: the package barrel does not re-export the agent views.
import {subagentAddView} from "../../../../packages/agenta-entity-ui/src/DrillInView/SchemaControls/agentTemplate/views/subagentAddView"
import {subagentView} from "../../../../packages/agenta-entity-ui/src/DrillInView/SchemaControls/agentTemplate/views/subagentView"
import type {StoryScope} from "../../../.storybook/decorators/withAgentaData"
import {
    subagentBridge,
    subagentQueries,
    subagentRevisionId,
    type SubagentBridgeOptions,
} from "../../../fixtures/builderLayout/mcp-subagents"

const panel: AgentPanelApi = {
    content: "configuration",
    toggle: async () => true,
    close: async () => true,
    configTab: "agent",
    setConfigTab: () => undefined,
    phone: false,
    available: {files: true, configuration: true, builder: false},
}

type Frame = "add" | "subagent"

/** Opens the frame's view the way "+" or a row does. */
const Open = ({frame, revisionId}: {frame: Frame; revisionId: string}) => {
    const stack = useViewStack()
    useEffect(() => {
        const agent: ViewTarget = {kind: "agent_draft", revisionId}
        if (frame === "add") void stack.open(subagentAddView, {}, agent)
        if (frame === "subagent")
            void stack.open(
                subagentView,
                {item: {list: "tools" as const, key: "email-writer"}},
                agent,
            )
        // Open once on mount, like a click.
    }, [])
    return null
}

interface PanelFrameProps {
    frame: Frame
    revisionId: string
    bridge?: SubagentBridgeOptions
}

/** The Agent tab's view stack in the right panel, with one subagent view open. */
const PanelFrame = ({frame, revisionId, bridge}: PanelFrameProps) => (
    <AgentPanelContext.Provider value={panel}>
        <DrillInUIProvider components={{workflowReference: subagentBridge(bridge)}}>
            <div
                data-testid="agent-panel"
                className="ag-panel-raised flex h-[760px] w-[440px] flex-col border border-solid border-border"
            >
                <ViewStackHost rootTitle="Agent">
                    <Open frame={frame} revisionId={revisionId} />
                </ViewStackHost>
            </div>
        </DrillInUIProvider>
    </AgentPanelContext.Provider>
)

const meta = {
    title: "BuilderLayout/mcp-subagents/Subagents",
    component: PanelFrame,
    parameters: {
        layout: "padded",
        agenta: {
            queries: (scope: StoryScope) => subagentQueries(scope),
            args: (scope: StoryScope) => ({revisionId: subagentRevisionId(scope)}),
        },
    },
} satisfies Meta<typeof PanelFrame>

export default meta
type Story = StoryObj<typeof meta>

/** Add subagents. "Email writer" is added; one agent could not be loaded. */
export const AddSubagents: Story = {
    args: {frame: "add", revisionId: "", bridge: {failedSlugs: ["weekly-report"]}},
}

/** one subagent. Only the description can change; Configuration is read-only. */
export const Subagent: Story = {args: {frame: "subagent", revisionId: ""}}

/** The subagent's configuration could not be read: the description stays editable. */
export const SubagentConfigLoadError: Story = {
    args: {frame: "subagent", revisionId: "", bridge: {detailFailed: true}},
}
