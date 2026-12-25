// @vitest-environment jsdom
/**
 * Agent sharing around the channels on /m: the Access tab learns which channel connections
 * of the agent are still off.
 */
import {createElement} from "react"

import type {ChannelConnection, ChannelConnections} from "@agenta/settings-ui"
import {createStore, Provider} from "jotai"
import {renderToStaticMarkup} from "react-dom/server"
import {beforeEach, describe, expect, it, vi} from "vitest"

const {panelProps, channels} = vi.hoisted(() => ({
    panelProps: [] as Record<string, unknown>[],
    channels: {connections: null as unknown},
}))

vi.mock("@agenta/shared/state", async (importOriginal) => {
    const {atom: mockAtom} = await import("jotai")
    return {
        ...(await importOriginal<typeof import("@agenta/shared/state")>()),
        userAtom: mockAtom({id: "me", email: "me@example.com", username: "Me"}),
    }
})

vi.mock("@agenta/entity-ui/sharing", () => ({
    AgentPrivacyPanel: (props: Record<string, unknown>) => {
        panelProps.push(props)
        return null
    },
}))

vi.mock("@agenta/entities/sharing", async () => {
    const {atom: mockAtom} = await import("jotai")
    // One atom each: a new atom on every render would subscribe again on every render.
    const query = mockAtom({data: undefined, isPending: false, isError: false, refetch: vi.fn()})
    const members = mockAtom({data: {members: []}, isPending: false, isError: false})
    return {
        agentSharingQueryAtomFamily: () => query,
        sharingMembersQueryAtomFamily: () => members,
        sharingMemberRosterQueryAtom: mockAtom({data: [], isPending: false, isError: false}),
        setAgentVisibilityAtom: mockAtom(null, () => undefined),
        transferAgentAtom: mockAtom(null, () => undefined),
        takeAgentOwnershipAtom: mockAtom(null, () => undefined),
    }
})

vi.mock("../../src/features/agents/useAgentChannels", () => ({
    useAgentChannels: () => channels,
}))
vi.mock("../../src/features/agent-layout/useAgentRow", () => ({
    useAgentRow: () => ({row: {name: "Support triage"}}),
}))
vi.mock("../../src/features/context/useCurrentProject", () => ({
    useCurrentProject: () => ({project_name: "Acme support"}),
}))

vi.mock("@tanstack/react-query", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@tanstack/react-query")>()),
    useQueryClient: () => ({invalidateQueries: vi.fn()}),
}))

import {AccessTabBody} from "../../src/features/agent-layout/AccessTabBody"

beforeEach(() => {
    panelProps.length = 0
})

describe("the Access tab's channel state", () => {
    const slack = (over: Partial<ChannelConnection>): ChannelConnection => ({
        platform: "slack",
        kind: "hosted",
        status: "connected",
        dm: "allow",
        group: "allow",
        chats: [],
        agent: {id: "agent-1", name: "Support triage"},
        ...over,
    })
    const connections = (rows: ChannelConnection[]): ChannelConnections => ({
        slack: rows[0] ?? null,
        telegram: null,
        whatsapp: null,
        discord: null,
        teams: null,
        agentConnections: {slack: rows, telegram: [], whatsapp: [], discord: [], teams: []},
        allConnections: rows,
    })
    const render = (rows: ChannelConnection[]) => {
        channels.connections = connections(rows)
        renderToStaticMarkup(
            createElement(
                Provider,
                {store: createStore()},
                createElement(AccessTabBody, {
                    agentId: "agent-1",
                    workspaceId: "workspace-1",
                    projectId: "project-1",
                    onOpenChannels: () => undefined,
                }),
            ),
        )
    }

    it("names a platform whose connection is still off", () => {
        render([slack({connectionId: "a", workspaceName: "Acme", agentOff: true})])
        const props = panelProps.at(-1)!
        expect(props.channelsOff).toEqual(["Slack"])
    })

    it("names nothing when every connection answers", () => {
        render([
            slack({connectionId: "a", workspaceName: "Acme"}),
            slack({connectionId: "b", workspaceName: "Beta"}),
        ])
        expect(panelProps.at(-1)!.channelsOff).toEqual([])
    })
})
