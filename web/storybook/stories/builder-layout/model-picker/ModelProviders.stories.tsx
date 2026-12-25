import {useEffect} from "react"

import {
    builtinModelsView,
    providerAddView,
    providerListView,
} from "@agenta/entity-ui/secretProvider"
import {userAtom} from "@agenta/shared/state"
import {useViewStack, ViewStackHost, type ViewTarget} from "@agenta/ui/view-stack"
import type {Meta, StoryObj} from "@storybook/nextjs"

import type {StoryScope} from "../../../.storybook/decorators/withAgentaData"
import {
    MODEL_PICKER_USER_ID,
    modelProvidersQueries,
} from "../../../fixtures/builderLayout/model-picker"

import {AgentPanelContext, type AgentPanelApi} from "@/features/agent-layout/agentPanelContext"

const panel: AgentPanelApi = {
    content: "configuration",
    toggle: async () => true,
    close: async () => true,
    configTab: "agent",
    setConfigTab: () => undefined,
    phone: false,
    available: {files: true, configuration: true, builder: false},
}

type Frame = "list" | "add" | "builtin"

const PROJECT: ViewTarget = {kind: "project"}

/**
 * Opens the frame's view at depth 1. In the panel the add view and the card open one level
 * under the list; the story opens them alone, so the crumb skips "Model providers".
 */
const Open = ({frame}: {frame: Frame}) => {
    const stack = useViewStack()
    useEffect(() => {
        if (frame === "list") void stack.open(providerListView, {}, PROJECT)
        else if (frame === "add") void stack.open(providerAddView, {}, PROJECT)
        else void stack.open(builtinModelsView, {}, PROJECT)
        // Open once on mount, like a click.
    }, [])
    return null
}

const PanelFrame = ({frame}: {frame: Frame}) => (
    <AgentPanelContext.Provider value={panel}>
        <div
            data-testid="agent-panel"
            className="ag-panel-raised flex h-[720px] flex-col border border-solid border-border"
            style={{width: 440}}
        >
            <ViewStackHost rootTitle="Agent">
                <Open frame={frame} />
            </ViewStackHost>
        </div>
    </AgentPanelContext.Provider>
)

const meta = {
    title: "BuilderLayout/model-picker/Model providers",
    component: PanelFrame,
    parameters: {
        layout: "padded",
        agenta: {
            atoms: [[userAtom, {id: MODEL_PICKER_USER_ID, email: "bob@example.com"}]] as [
                typeof userAtom,
                unknown,
            ][],
            queries: (scope: StoryScope) => modelProvidersQueries(scope),
        },
    },
} satisfies Meta<typeof PanelFrame>

export default meta
type Story = StoryObj<typeof meta>

/** What the project has, with "Add provider" in the header. */
export const List: Story = {args: {frame: "list"}}

/** What is connected, then the subscriptions, API keys and cloud platforms to add. */
export const Add: Story = {args: {frame: "add"}}

/** Agenta's own models, locked. */
export const Builtin: Story = {args: {frame: "builtin"}}
