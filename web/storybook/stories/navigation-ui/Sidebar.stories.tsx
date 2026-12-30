import {
    type SidebarListState,
    type SidebarScope,
    type SidebarSessionItem,
    type SidebarSurface,
} from "@agenta/navigation/sidebar"
import {ProjectMark, SidebarHeader, SidebarShell, TriggerRow} from "@agenta/navigation-ui/sidebar"
import {AutomationIcon} from "@agenta/ui/icons"
import {ChatsIcon, HouseIcon, RobotIcon} from "@phosphor-icons/react"
import type {Meta, StoryObj} from "@storybook/nextjs"
import {atom} from "jotai"

const noop = () => undefined
const PATH = "/w/ws/p/pr"

const session = (
    key: string,
    title: string,
    mark: SidebarSessionItem["mark"] = null,
): SidebarSessionItem => ({
    key,
    title,
    link: `${PATH}/sessions/${key}`,
    mark,
    menu: () => [[{key: "rename", label: "Rename", onSelect: noop}]],
    onRename: async () => true,
})

const READY: SidebarListState = {
    kind: "ready",
    tail: {kind: "none"},
    groups: [
        {
            key: "agent:triage",
            title: "Support triage",
            mark: null,
            icon: <RobotIcon size={16} />,
            open: true,
            onToggle: noop,
            add: {link: `${PATH}/agents/triage`, label: "New session with Support triage"},
            enter: {label: "Open Support triage", onClick: noop},
            rows: [
                session("s1", "Charged twice for March"),
                session("s2", "Login fails on Safari", "running"),
                session("s3", "Refund for order 48213", "waiting"),
            ],
        },
        {
            key: "agent:email",
            title: "Email writer",
            mark: null,
            icon: <RobotIcon size={16} />,
            open: true,
            onToggle: noop,
            rows: [session("s4", "Renewal reminder, second draft", "live")],
        },
    ],
}

const scopeOf = (state: SidebarListState): SidebarScope => ({
    id: "story",
    useSelection: () => ({mode: "route"}),
    useSections: () => [
        {
            kind: "pages",
            key: "pages",
            items: [
                {key: "home", title: "Home", icon: <HouseIcon size={16} />, link: `${PATH}/apps`},
                {
                    key: "agents",
                    title: "Agents",
                    icon: <RobotIcon size={16} />,
                    link: `${PATH}/agents`,
                },
                {
                    key: "sessions",
                    title: "Sessions",
                    icon: <ChatsIcon size={16} />,
                    link: `${PATH}/sessions`,
                    matchLinks: [],
                },
                {
                    key: "automations",
                    title: "Automations",
                    icon: <AutomationIcon size={16} />,
                    link: `${PATH}/automations`,
                },
            ],
        },
        {kind: "list", key: "sessions", state},
    ],
    header: () => (
        <SidebarHeader onToggle={noop}>
            <TriggerRow icon={<ProjectMark />} name="Customer support" arrow="hover" />
        </SidebarHeader>
    ),
    footer: () => null,
})

const openAtom = atom(false)
const closedAtom = atom(true)

const Sidebar = ({
    state = READY,
    collapsed = false,
    surface = "docked",
}: {
    state?: SidebarListState
    collapsed?: boolean
    surface?: SidebarSurface
}) => (
    <div className="flex" style={{height: 640, width: surface === "phone" ? 375 : undefined}}>
        <SidebarShell
            scope={scopeOf(state)}
            surface={surface}
            collapsedAtom={collapsed ? closedAtom : openAtom}
            path={`${PATH}/sessions/s1`}
        />
    </div>
)

const meta = {
    title: "@agenta/navigation-ui/Sidebar",
    component: Sidebar,
    parameters: {layout: "fullscreen"},
} satisfies Meta<typeof Sidebar>

export default meta
type Story = StoryObj<typeof meta>

export const Sessions: Story = {}
export const Dark: Story = {globals: {theme: "dark"}}
export const Collapsed: Story = {args: {collapsed: true}}
export const Phone: Story = {args: {surface: "phone"}}
export const Loading: Story = {args: {state: {kind: "loading", icons: true}}}
export const NoSessions: Story = {args: {state: {kind: "empty"}}}
export const NoMatch: Story = {args: {state: {kind: "no-match", text: "No sessions are running."}}}
export const Failed: Story = {
    args: {
        state: {
            kind: "failed",
            text: "Could not load sessions.",
            onRetry: noop,
            retrying: false,
        },
    },
}
