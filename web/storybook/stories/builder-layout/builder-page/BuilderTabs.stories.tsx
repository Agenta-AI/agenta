import {useState} from "react"

import {PaneBar, PaneShell} from "@agenta/ui/pane"
import type {Meta, StoryObj} from "@storybook/nextjs"

import {
    builderTabKey,
    type BuilderTab,
} from "../../../../mobile/src/features/builder-page/builderTabs"
import {TAB_KIND_ICONS} from "../../../../mobile/src/features/builder-page/tabKindIcons"
import {B03_ACTIVE, B03_TABS} from "../../../fixtures/builderLayout/builder-page"

/** The pane bar at the top of the builder pane (B03), at the pane width of the canvas. */
const TabStripFrame = ({tabs, initialActive}: {tabs: BuilderTab[]; initialActive: string}) => {
    const [active, setActive] = useState<string | null>(initialActive)
    const [open, setOpen] = useState(tabs)
    return (
        <div data-testid="builder-tabs-story" className="h-40 w-[600px]">
            <PaneShell
                layout={{kind: "page"}}
                bar={
                    <PaneBar
                        tabs={open.map((tab) => ({
                            id: builderTabKey(tab),
                            label: tab.name,
                            mark: TAB_KIND_ICONS[tab.kind],
                            status: "idle",
                            badge: tab.dot ? "Changed by the builder" : undefined,
                            closable: true,
                        }))}
                        active={active}
                        panelId="builder-tabs-body"
                        onActivate={setActive}
                        onCloseTab={(key) => {
                            setOpen((current) =>
                                current.filter((tab) => builderTabKey(tab) !== key),
                            )
                            if (key === active) setActive(null)
                        }}
                    />
                }
            >
                <div id="builder-tabs-body" role="tabpanel" />
            </PaneShell>
        </div>
    )
}

const meta = {
    title: "BuilderLayout/builder-page/Builder tabs",
    component: TabStripFrame,
    parameters: {layout: "centered"},
    args: {tabs: B03_TABS, initialActive: B03_ACTIVE},
} satisfies Meta<typeof TabStripFrame>

export default meta
type Story = StoryObj<typeof meta>

/** B03: the tabs scroll when they do not fit; "Email writer" is active. */
export const PaneTabs: Story = {}

/** A tab the builder changed while another tab was active shows a dot. */
export const ChangedTab: Story = {
    args: {
        tabs: B03_TABS.map((tab) => (tab.name === "Lead finder" ? {...tab, dot: true} : tab)),
    },
}
