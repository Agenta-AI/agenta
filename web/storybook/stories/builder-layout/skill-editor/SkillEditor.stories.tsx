import {useEffect} from "react"

import {AgentPanelContext, type AgentPanelApi} from "@/features/agent-layout/agentPanelContext"
import {DrillInUIProvider} from "@agenta/entity-ui/drill-in"
import {useSkillsBridge} from "@agenta/skills-ui"
import {useViewStack, ViewStackHost, type ConfigItemRef} from "@agenta/ui/view-stack"
import type {Meta, StoryObj} from "@storybook/nextjs"
import {userEvent, within} from "storybook/test"

// Imported from source: the package barrel does not re-export the agent's views.
import {skillView} from "../../../../packages/agenta-entity-ui/src/DrillInView/SchemaControls/agentTemplate/views/skillView"
import type {StoryScope} from "../../../.storybook/decorators/withAgentaData"
import {
    skillEditorQueries,
    skillEditorRevisionId,
    skillItemKeys,
} from "../../../fixtures/builderLayout/skill-editor"

const panel: AgentPanelApi = {
    content: "configuration",
    toggle: async () => true,
    close: async () => true,
    configTab: "agent",
    setConfigTab: () => undefined,
    phone: false,
    available: {files: true, configuration: true, builder: false},
}

type Kind = "agentOnly" | "registry"

/** Opens the skill view the way a click on the skill's row does. */
const Open = ({kind, revisionId}: {kind: Kind; revisionId: string}) => {
    const stack = useViewStack()
    useEffect(() => {
        const item: ConfigItemRef = {list: "skills", key: skillItemKeys[kind]}
        void stack.open(skillView, {item}, {kind: "agent_draft", revisionId})
        // Open once on mount, like a click.
    }, [])
    return null
}

/** The Agent tab's view stack in the right panel (440 x 820), with one skill open. */
const PanelFrame = ({kind, revisionId}: {kind: Kind; revisionId: string}) => {
    const skills = useSkillsBridge()
    return (
        <DrillInUIProvider components={{skills}}>
            <AgentPanelContext.Provider value={panel}>
                <div
                    data-testid="agent-panel"
                    className="ag-panel-raised flex h-[820px] w-[440px] flex-col border border-solid border-border"
                >
                    <ViewStackHost rootTitle="Agent">
                        <Open kind={kind} revisionId={revisionId} />
                    </ViewStackHost>
                </div>
            </AgentPanelContext.Provider>
        </DrillInUIProvider>
    )
}

const meta = {
    title: "BuilderLayout/F07 Skill editor",
    component: PanelFrame,
    parameters: {
        layout: "padded",
        agenta: {
            queries: (scope: StoryScope) => skillEditorQueries(scope),
            args: (scope: StoryScope) => ({revisionId: skillEditorRevisionId(scope)}),
        },
    },
} satisfies Meta<typeof PanelFrame>

export default meta
type Story = StoryObj<typeof meta>

const body = () => within(document.body)
const openMenu = async (canvasElement: HTMLElement) =>
    userEvent.click(await within(canvasElement).findByRole("button", {name: "More actions"}))
const openFile = async (canvasElement: HTMLElement) =>
    userEvent.click(await within(canvasElement).findByText("examples.md"))

/** An agent-only skill: its fields, its files and the program switch. */
export const AgentOnly: Story = {
    args: {kind: "agentOnly", revisionId: ""},
    play: async ({canvasElement}) => {
        await within(canvasElement).findByText("examples.md")
    },
}

export const AgentOnlyMenu: Story = {
    args: {kind: "agentOnly", revisionId: ""},
    play: async ({canvasElement}) => {
        await openMenu(canvasElement)
        await body().findByText("Publish to skill registry")
    },
}

/** A file opens in the same view, in place of the fields. */
export const FileOpen: Story = {
    args: {kind: "agentOnly", revisionId: ""},
    play: async ({canvasElement}) => {
        await openFile(canvasElement)
        await within(canvasElement).findByRole("button", {name: "ticket-triage"})
    },
}

export const RemovedFile: Story = {
    args: {kind: "agentOnly", revisionId: ""},
    play: async ({canvasElement}) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByRole("button", {name: "Remove examples.md"}))
        await body().findByText("Undo")
    },
}

export const Upload: Story = {
    args: {kind: "agentOnly", revisionId: ""},
    play: async ({canvasElement}) => {
        await openMenu(canvasElement)
        await userEvent.click(await body().findByText("Upload into skill"))
        await within(canvasElement).findByText("Browse files")
    },
}

export const Registry: Story = {
    args: {kind: "registry", revisionId: ""},
    play: async ({canvasElement}) => {
        await within(canvasElement).findByText(/Used by/)
    },
}

export const RegistryMenu: Story = {
    args: {kind: "registry", revisionId: ""},
    play: async ({canvasElement}) => {
        await openMenu(canvasElement)
        await body().findByText("Archive")
    },
}
