import {DockStack, QuestionDock} from "@agenta/chat/dock"
import type {Meta, StoryObj} from "@storybook/nextjs"

import {CHOICE_FORM_META} from "../../../fixtures/builderLayout/choice-form"

/**
 * The "Decisions for you" form of the builder: the question dock showing one recorded
 * `request_input` call. Two single choices (recommended first and preselected) and one long text
 * field. The header segment switches between all questions and one at a time.
 */
const ChoiceFormDemo = () => (
    <div data-testid="choice-form" className="w-[760px] bg-background p-4">
        <DockStack
            entries={[
                {
                    key: CHOICE_FORM_META.toolCallId,
                    kind: "question",
                    name: "Builder",
                    mark: null,
                    status: "Has a question",
                    render: () => (
                        <QuestionDock
                            meta={CHOICE_FORM_META}
                            settle={() => true}
                            asker="Builder"
                            access={{kind: "can-answer"}}
                        />
                    ),
                },
            ]}
        />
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
