import {ElicitationDock} from "@agenta/chat/components"
import type {Meta, StoryObj} from "@storybook/nextjs"

import {makeChoiceFormDockState} from "../../../fixtures/builderLayout/choice-form"

/**
 * The "Decisions for you" form of the builder (task 28.2): the elicitation card showing one
 * recorded `request_input` call. Two single choices (recommended first and preselected) and one
 * multiline field, all on one screen with one Accept. The header switch moves to one question at
 * a time.
 */
const ChoiceFormDemo = () => (
    <div data-testid="choice-form" className="w-[760px] bg-background p-4">
        <ElicitationDock elicits={makeChoiceFormDockState()} onOutput={() => true} />
    </div>
)

const meta = {
    title: "BuilderLayout/choice-form/Choice form",
    component: ChoiceFormDemo,
    parameters: {layout: "centered"},
} satisfies Meta<typeof ChoiceFormDemo>

export default meta
type Story = StoryObj<typeof meta>

/** Every decision at once: the recommended options are picked before the person touches anything. */
export const FirstChoice: Story = {}
