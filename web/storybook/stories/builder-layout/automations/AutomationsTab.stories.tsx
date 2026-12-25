import {AutomationList, useAgentAutomations} from "@agenta/automation-ui"
import {PaneBody, PanePage} from "@agenta/ui/pane"
import type {Meta, StoryObj} from "@storybook/nextjs"

import type {StoryScope} from "../../../.storybook/decorators/withAgentaData"
import {
    automationTabArgs,
    automationTabQueries,
    noAutomationQueries,
} from "../../../fixtures/builderLayout/automations-tab"

const noop = () => undefined

/** The Automations tab of an agent, in the pane or on a phone. */
const AutomationsTab = ({
    revisionId,
    viewer = false,
    phone = false,
}: {
    revisionId: string
    viewer?: boolean
    phone?: boolean
}) => {
    const {load} = useAgentAutomations(revisionId)
    return (
        <div
            className="flex flex-col border border-solid border-border"
            style={phone ? {width: 390, height: 844} : {width: 440, height: 720}}
        >
            <PanePage phone={phone}>
                <PaneBody>
                    <AutomationList
                        load={load}
                        canEdit={!viewer}
                        runNow={{kind: "playground", revisionId}}
                        onOpen={noop}
                        onOpenRuns={noop}
                        onAdd={noop}
                    />
                </PaneBody>
            </PanePage>
        </div>
    )
}

const meta = {
    title: "BuilderLayout/automations/Automations tab",
    component: AutomationsTab,
    parameters: {
        layout: "padded",
        agenta: {queries: automationTabQueries, args: automationTabArgs},
    },
    args: {revisionId: ""},
} satisfies Meta<typeof AutomationsTab>

export default meta
type Story = StoryObj<typeof meta>

export const Tab: Story = {}

/** No menu entry that changes something, and nothing to add. */
export const Viewer: Story = {args: {viewer: true}}

export const Empty: Story = {
    parameters: {agenta: {queries: noAutomationQueries, args: automationTabArgs}},
}

export const Phone: Story = {args: {phone: true}}

/** A name longer than its row. */
export const PhoneLongName: Story = {
    args: {phone: true},
    parameters: {
        agenta: {
            queries: (scope: StoryScope) => automationTabQueries(scope, {long: true}),
            args: automationTabArgs,
        },
    },
}
