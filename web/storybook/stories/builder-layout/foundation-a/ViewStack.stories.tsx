import {useEffect, useState} from "react"

import {PaneShell, UnsavedChangesDialog} from "@agenta/ui/pane"
import {
    defineView,
    useViewForm,
    useViewStack,
    useViewTitle,
    ViewStackHost,
    type ViewProps,
} from "@agenta/ui/view-stack"
import type {Meta, StoryObj} from "@storybook/nextjs"

const InstructionsBody = ({params}: ViewProps<{file: string}>) => {
    const [text, setText] = useState("Be terse. Answer in one line.")
    useViewTitle(params.file)
    useViewForm({
        dirty: text !== "Be terse. Answer in one line.",
        blocked: null,
        save: async () => true,
        leaveDescription: "Save your changes to this agent draft, or discard them?",
    })
    return (
        <textarea
            className="min-h-0 flex-1 rounded-md border border-solid border-border p-2 text-sm"
            value={text}
            onChange={(e) => setText(e.target.value)}
        />
    )
}
const instructionsView = defineView<{file: string}>({
    id: "story.instructions",
    apply: "on_save",
    Component: InstructionsBody,
})

const Root = () => {
    const stack = useViewStack()
    useEffect(() => {
        void stack.open(
            instructionsView,
            {file: "AGENTS.md"},
            {kind: "agent_draft", revisionId: "rev"},
        )
        // Open once on mount, like a row click.
    }, [])
    return <div className="text-sm">Agent tab</div>
}

const ViewOpen = () => (
    <div className="h-[520px] w-[440px] border border-solid border-border">
        <PaneShell layout={{kind: "page"}}>
            <ViewStackHost rootTitle="Agent">
                <Root />
            </ViewStackHost>
        </PaneShell>
    </div>
)

const meta = {
    title: "BuilderLayout/foundation-a/View stack",
    component: ViewOpen,
    parameters: {layout: "padded"},
} satisfies Meta<typeof ViewOpen>

export default meta
type Story = StoryObj<typeof meta>

/** A view at depth 1 with its breadcrumb and Cancel and Save. */
export const View: Story = {globals: {theme: "light"}}

/** The generic unsaved-changes dialog, with the description of an agent view. */
const UnsavedDialogRender = () => (
    <UnsavedChangesDialog
        question={{
            description: "Save your changes to this agent draft, or discard them?",
            offer: "save",
        }}
        saving={false}
        onAnswer={() => undefined}
    />
)

export const UnsavedDialog: Story = {
    globals: {theme: "light"},
    render: () => <UnsavedDialogRender />,
}

export const UnsavedDialogDark: Story = {...UnsavedDialog, globals: {theme: "dark"}}
