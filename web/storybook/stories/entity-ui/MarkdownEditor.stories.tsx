import {useState} from "react"

import {MarkdownEditor} from "@agenta/entity-ui/drill-in"
import type {Meta, StoryObj} from "@storybook/nextjs"

const SAMPLE = `# Role

You are a support triage agent.

## Guardrails

- Never share internal data.
- Ask one clarifying question when a request is ambiguous.
`

const meta = {
    title: "@agenta/entity-ui/DrillIn/MarkdownEditor",
    component: MarkdownEditor,
    parameters: {layout: "padded"},
    args: {"aria-label": "AGENTS.md", value: SAMPLE, onChange: () => undefined, view: "rendered"},
} satisfies Meta<typeof MarkdownEditor>

export default meta
type Story = StoryObj<typeof meta>

const Live = ({width, disabled}: {width: number; disabled?: boolean}) => {
    const [value, setValue] = useState(SAMPLE)
    return (
        <div className="flex h-96 flex-col" style={{width}}>
            <MarkdownEditor
                aria-label="AGENTS.md"
                value={value}
                onChange={setValue}
                view="rendered"
                disabled={disabled}
                grow
            />
        </div>
    )
}

/** In a pane the text styles are in one menu. */
export const Pane: Story = {render: () => <Live width={400} />}

/** With room every text style is a button. */
export const Wide: Story = {render: () => <Live width={760} />}

export const ReadOnly: Story = {render: () => <Live width={400} disabled />}
