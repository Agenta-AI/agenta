// @vitest-environment jsdom
/** Rename from the menu of an agent, a session or a Builder chat, then Escape: the focus is on its button again. */
import type {SessionStream} from "@agenta/entities/session"
import {sessionRowVm} from "@agenta/sessions/row"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

vi.mock("@agenta/entity-ui/agent", async (original) => ({
    ...(await original<object>()),
    AgentChip: () => null,
}))

vi.mock("next/router", () => ({
    default: {},
    useRouter: () => ({basePath: "/m", push: async () => true}),
}))

import {AgentActivityRowCells} from "@/features/agents/AgentActivityRowCells"
import {AgentRowCells} from "@/features/agents/AgentRowCells"
import type {AgentRowActions} from "@/features/agents/useAgentRowActions"
import {BuilderChatTitle} from "@/features/builder-page/BuilderChatTitle"
import {SessionRowCells} from "@/features/sessions/SessionRowCells"

afterEach(cleanup)

const vm = sessionRowVm({session_id: "s1", name: "Chat"} as SessionStream, {
    pinned: false,
    pending: undefined,
})
const session = {
    vm,
    entries: [{key: "rename", label: "Rename"}],
    onMenuSelect: () => undefined,
    onRenameRow: async () => true,
}

it.each([
    {
        name: "agent",
        label: "Agent actions",
        row: (
            <AgentRowCells
                row={{
                    id: "wf-1",
                    name: "Support",
                    description: null,
                    updatedAt: null,
                    ownerName: "You",
                    ownerId: "u1",
                    isPrivate: false,
                    archived: false,
                    waiting: 0,
                }}
                narrow
                onOpen={() => undefined}
                actions={{} as AgentRowActions}
            />
        ),
    },
    {
        name: "session",
        label: "Actions for Chat",
        row: <SessionRowCells {...session} narrow hideAgent onTogglePin={() => undefined} />,
    },
    {
        name: "session of an agent",
        label: "Actions for Chat",
        row: <AgentActivityRowCells {...session} />,
    },
    {
        name: "Builder chat title",
        label: "Actions for Chat",
        row: (
            <BuilderChatTitle
                title="Chat"
                session={vm.stream}
                sessionId="s1"
                workspaceId="w1"
                projectId="p1"
                userId="u1"
            />
        ),
    },
])("$name", async ({label, row}) => {
    render(<QueryClientProvider client={new QueryClient()}>{row}</QueryClientProvider>)
    const menu = screen.getByRole("button", {name: label})
    menu.focus()
    fireEvent.keyDown(menu, {key: "Enter"})
    fireEvent.click(await screen.findByRole("menuitem", {name: "Rename"}))
    const field = await screen.findByRole("textbox")
    await waitFor(() => expect(document.activeElement).toBe(field))
    fireEvent.keyDown(field, {key: "Escape"})
    expect(document.activeElement).toBe(screen.getByRole("button", {name: label}))
})
