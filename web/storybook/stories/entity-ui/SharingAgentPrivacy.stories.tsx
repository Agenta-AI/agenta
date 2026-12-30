import {useState} from "react"

import type {AgentSharingState, ShareDisclosure} from "@agenta/entities/sharing"
import {AgentPrivacyPanel, type AgentPrivacyProps} from "@agenta/entity-ui/sharing"
import type {SharingWriteResult} from "@agenta/sessions-ui/sharing"
import {PaneBody, PaneShell} from "@agenta/ui/pane"
import type {Meta, StoryObj} from "@storybook/nextjs"

const alice = {user_id: "u-alice", email: "alice@acme.com", name: "Alice Martin"}
const MEMBERS = [
    alice,
    {user_id: "u-bob", email: "bob@acme.com", name: "Bob Lee"},
    {user_id: "u-carol", email: "carol@acme.com", name: "Carol Ng"},
]
const DISCLOSURE: ShareDisclosure = {
    connections: [
        {provider: "composio", integration: "gmail", connection: "c1"},
        {provider: "composio", integration: "shopify", connection: "c2"},
    ],
    turns_use_run_credentials: true,
    files_and_tool_results_shared: true,
    trace_readers_can_read: true,
}

const state = (over: Partial<AgentSharingState> = {}): AgentSharingState => ({
    policy: {visibility: "private", owner_user_id: alice.user_id},
    owner_is_active: true,
    my_role: "owner",
    can_take_ownership: false,
    ...over,
})

interface PrivacyStoryProps {
    load: "loading" | "error" | AgentSharingState
    result?: SharingWriteResult
    channelsOff?: string[]
}

function Privacy({load, result = "ok", channelsOff}: PrivacyStoryProps) {
    const [state, setState] = useState(load)
    const [search, setSearch] = useState("")
    const props: AgentPrivacyProps = {
        agentId: "agent-1",
        agentName: "Support triage",
        projectName: "Acme support",
        load:
            state === "loading"
                ? {kind: "loading"}
                : state === "error"
                  ? {kind: "error", title: "Could not load access", onRetry: () => undefined}
                  : {kind: "ready", value: {state, disclosure: DISCLOSURE}},
        owner: alice,
        channelsOff,
        onOpenChannels: () => undefined,
        members: {
            list: MEMBERS.filter((m) =>
                (m.name ?? "").toLowerCase().startsWith(search.toLowerCase()),
            ),
            search,
            onSearch: setSearch,
            status: "ready",
            onRetry: () => undefined,
        },
        onSetVisibility: async (visibility) => {
            if (result === "ok" && typeof state === "object") {
                setState({...state, policy: {...state.policy, visibility}})
            }
            return result
        },
        onTransfer: async () => result,
        onTakeOwnership: async () => result,
    }
    return (
        <div className="flex h-120 w-100 flex-col">
            <PaneShell layout={{kind: "docked", size: "regular"}}>
                <PaneBody>
                    <AgentPrivacyPanel {...props} />
                </PaneBody>
            </PaneShell>
        </div>
    )
}

const meta = {
    title: "@agenta/entity-ui/Sharing/AgentPrivacy",
    component: Privacy,
    parameters: {
        layout: "padded",
        docs: {
            description: {
                component:
                    "The Access tab of the agent pane. Picking the other choice opens its confirm; nothing changes before.",
            },
        },
    },
} satisfies Meta<typeof Privacy>
export default meta
type Story = StoryObj<typeof meta>

export const OwnerPrivate: Story = {args: {load: state()}}
export const OwnerShared: Story = {
    args: {load: state({policy: {visibility: "project", owner_user_id: alice.user_id}})},
}
export const ReadOnlyNotOwner: Story = {
    args: {
        load: state({
            policy: {visibility: "project", owner_user_id: alice.user_id},
            my_role: "viewer",
        }),
    },
}
export const LockedOwnerLeft: Story = {
    args: {
        load: state({
            policy: {visibility: "project", owner_user_id: alice.user_id},
            owner_is_active: false,
            my_role: "viewer",
        }),
    },
}
export const TakeOwnership: Story = {
    args: {
        load: state({
            policy: {visibility: "project", owner_user_id: alice.user_id},
            owner_is_active: false,
            my_role: "viewer",
            can_take_ownership: true,
        }),
    },
}
export const NoOwner: Story = {
    args: {
        load: state({
            policy: {visibility: "project", owner_user_id: null},
            my_role: "viewer",
            can_take_ownership: true,
        }),
    },
}
export const OwnerCameBack: Story = {
    args: {...TakeOwnership.args, result: "owner_active"} as PrivacyStoryProps,
}
export const ConflictError: Story = {
    args: {
        load: state({policy: {visibility: "project", owner_user_id: alice.user_id}}),
        result: "conflict",
    },
    parameters: {docs: {description: {story: 'Pick "Only me" and confirm to see the 409 note.'}}},
}
export const SlackStillOff: Story = {
    args: {
        load: state({policy: {visibility: "project", owner_user_id: alice.user_id}}),
        channelsOff: ["Slack"],
    },
}
export const Loading: Story = {args: {load: "loading"}}
export const LoadError: Story = {args: {load: "error"}}
