import {AutomationRunHistory} from "@agenta/automation-ui"
import {PaneBody, PanePage} from "@agenta/ui/pane"
import type {Meta, StoryObj} from "@storybook/nextjs"

import type {StoryScope} from "../../../.storybook/decorators/withAgentaData"
import {DAILY_SUMMARY, runHistoryQueries} from "../../../fixtures/builderLayout/automations"

const noop = () => undefined

/** The run history of one automation, in the pane or on a phone. */
const RunHistory = ({phone = false}: {phone?: boolean}) => (
    <div
        className="flex flex-col border border-solid border-border"
        style={phone ? {width: 390, height: 844} : {width: 440, height: 640}}
    >
        <PanePage phone={phone}>
            <PaneBody>
                <AutomationRunHistory
                    automation={DAILY_SUMMARY}
                    canFilter={false}
                    runNow={{onRun: noop, busy: false}}
                    selectedId={null}
                    onOpenRun={noop}
                />
            </PaneBody>
        </PanePage>
    </div>
)

const meta = {
    title: "BuilderLayout/automations/Run history",
    component: RunHistory,
    parameters: {
        layout: "padded",
        agenta: {queries: (scope: StoryScope) => runHistoryQueries(scope)},
    },
} satisfies Meta<typeof RunHistory>

export default meta
type Story = StoryObj<typeof meta>

export const List: Story = {}
export const Phone: Story = {args: {phone: true}}

/** No run yet, with "Run now". */
export const NoRuns: Story = {
    parameters: {agenta: {queries: (scope: StoryScope) => runHistoryQueries(scope, [])}},
}
