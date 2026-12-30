import {useEffect, type ReactNode} from "react"

import {AgentPanelContext, type AgentPanelApi} from "@/features/agent-layout/agentPanelContext"
import {ConfigurationRoot} from "@/features/agent-layout/ConfigurationRoot"
import {AgentEditorContext, DrillInUIProvider} from "@agenta/entity-ui/drill-in"
import {useSkillsBridge} from "@agenta/skills-ui"
import {useViewStack, ViewStackHost} from "@agenta/ui/view-stack"
import type {Meta, StoryObj} from "@storybook/nextjs"
import {userEvent, within} from "storybook/test"

// Imported from source: the package barrel does not re-export the agent's views.
import {skillAddView} from "../../../../packages/agenta-entity-ui/src/DrillInView/SchemaControls/agentTemplate/views/skillAddView"
import type {StoryScope} from "../../../.storybook/decorators/withAgentaData"
import {
    skillNewAgentTabQueries,
    skillNewQueries,
    skillNewRevisionId,
} from "../../../fixtures/builderLayout/skill-new"
import {workflowIds} from "../../../fixtures/workflow"

const panel: AgentPanelApi = {
    content: "configuration",
    toggle: async () => true,
    close: async () => true,
    configTab: "agent",
    setConfigTab: () => undefined,
    phone: false,
    available: {files: true, configuration: true, builder: false},
}

const PANEL = "ag-panel-raised flex h-[820px] w-[440px] flex-col border border-solid border-border"

/** Opens "Add skills" the way the section's add button does. */
const OpenAddSkills = ({revisionId}: {revisionId: string}) => {
    const stack = useViewStack()
    useEffect(() => {
        void stack.open(skillAddView, {}, {kind: "agent_draft", revisionId})
        // Open once on mount, like a click.
    }, [])
    return null
}

/** The Agent tab's view stack in the right panel (440 x 820), with "Add skills" open. */
const AddSkillsPanel = ({revisionId}: {revisionId: string}) => {
    const skills = useSkillsBridge()
    return (
        <DrillInUIProvider components={{skills}}>
            <AgentPanelContext.Provider value={panel}>
                <AgentEditorContext.Provider value={{revisionId, readOnly: false}}>
                    <div data-testid="agent-panel" className={PANEL}>
                        <ViewStackHost rootTitle="Agent">
                            <OpenAddSkills revisionId={revisionId} />
                        </ViewStackHost>
                    </div>
                </AgentEditorContext.Provider>
            </AgentPanelContext.Provider>
        </DrillInUIProvider>
    )
}

const meta = {
    title: "BuilderLayout/skill-new/New skill flows",
    component: AddSkillsPanel,
    parameters: {
        layout: "padded",
        agenta: {
            queries: (scope: StoryScope) => skillNewQueries(scope),
            args: (scope: StoryScope) => ({revisionId: skillNewRevisionId(scope)}),
        },
    },
} satisfies Meta<typeof AddSkillsPanel>

export default meta
type Story = StoryObj<typeof meta>

const args = {revisionId: ""}

const openNewSkill = async (canvasElement: HTMLElement) => {
    const canvas = within(canvasElement)
    await canvas.findByText("refund-check")
    await userEvent.click(canvas.getByRole("button", {name: "New skill"}))
    await canvas.findByText("Write a skill")
}

/** The registry, with the skills of this agent on top. */
export const AddSkills: Story = {
    args,
    play: async ({canvasElement}) => {
        await within(canvasElement).findByText("refund-check")
    },
}

/** A click on a row adds the skill; the row moves to "Added". */
export const AddOne: Story = {
    args,
    play: async ({canvasElement}) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByRole("button", {name: "Add refund-check"}))
        await canvas.findByRole("button", {name: "Remove refund-check"})
    },
}

export const SearchNoMatch: Story = {
    args,
    play: async ({canvasElement}) => {
        const canvas = within(canvasElement)
        await canvas.findByText("refund-check")
        await userEvent.type(canvas.getByPlaceholderText("Search skills"), "zzz")
        await canvas.findByText("No skills match your search")
    },
}

export const EmptyRegistry: Story = {
    args,
    parameters: {
        agenta: {
            queries: (scope: StoryScope) => skillNewQueries(scope, {emptyRegistry: true}),
            args: (scope: StoryScope) => ({revisionId: skillNewRevisionId(scope)}),
        },
    },
    play: async ({canvasElement}) => {
        await within(canvasElement).findByText("No skills yet")
    },
}

/** New skill: the four ways to start. */
export const ChooseHow: Story = {
    args,
    play: async ({canvasElement}) => openNewSkill(canvasElement),
}

export const Write: Story = {
    args,
    play: async ({canvasElement}) => {
        const canvas = within(canvasElement)
        await openNewSkill(canvasElement)
        await userEvent.click(canvas.getByText("Write a skill"))
        await canvas.findByRole("button", {name: "Create and add"})
    },
}

/** The repository link and "Find skills" (the search itself needs a backend). */
export const ImportFromGithub: Story = {
    args,
    play: async ({canvasElement}) => {
        const canvas = within(canvasElement)
        await openNewSkill(canvasElement)
        await userEvent.click(canvas.getByText("Import from GitHub"))
        await canvas.findByRole("button", {name: "Find skills"})
    },
}

/** The skills bridge, as the app's drill-in provider wires it. */
const SkillsBridgeProvider = ({children}: {children: ReactNode}) => {
    const skills = useSkillsBridge()
    return <DrillInUIProvider components={{skills}}>{children}</DrillInUIProvider>
}

/** The Agent tab, for the Skills section and its rows. */
const AgentTabPanel = ({
    projectId,
    workflowId,
    revisionId,
}: {
    projectId: string
    workflowId: string
    revisionId: string
}) => (
    <SkillsBridgeProvider>
        <AgentPanelContext.Provider value={panel}>
            <AgentEditorContext.Provider value={{revisionId, readOnly: false}}>
                <div data-testid="agent-panel" className={PANEL}>
                    <ViewStackHost rootTitle="Agent">
                        <ConfigurationRoot
                            agentId={workflowId}
                            revisionId={revisionId}
                            sessionId="session"
                            workspaceId="workspace"
                            projectId={projectId}
                            phoneSection={null}
                            onCloseSection={() => undefined}
                        />
                    </ViewStackHost>
                </div>
            </AgentEditorContext.Provider>
        </AgentPanelContext.Provider>
    </SkillsBridgeProvider>
)

const agentTab = {
    render: (props: {projectId: string; workflowId: string; revisionId: string}) => (
        <AgentTabPanel {...props} />
    ),
    parameters: {
        agenta: {
            queries: (scope: StoryScope) => skillNewAgentTabQueries(scope),
            args: (scope: StoryScope) => workflowIds(scope),
        },
    },
}

/** Remove acts at once, with Undo. */
export const RemovedSkill: StoryObj<typeof AgentTabPanel> = {
    ...agentTab,
    args: {projectId: "", workflowId: "", revisionId: ""},
    play: async ({canvasElement}) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByRole("button", {name: "Remove ticket-labels"}))
        await within(document.body).findByText("Undo")
    },
}
