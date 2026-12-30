import {useState} from "react"

import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import type {Meta, StoryObj} from "@storybook/nextjs"

import {BuilderHeader} from "../../../../mobile/src/features/builder/BuilderHeader"
import {ChatHistoryList} from "../../../../mobile/src/features/builder/ChatHistoryList"
import {ContextChip} from "../../../../mobile/src/features/builder/ContextChip"
import {NewChatIntro} from "../../../../mobile/src/features/builder/NewChatIntro"
import type {BuilderSubject} from "../../../../mobile/src/features/builder/pageContext"
import {QuickActions} from "../../../../mobile/src/features/builder/QuickActions"
import {RecentChats} from "../../../../mobile/src/features/builder/RecentChats"
import {pageSessionIdAtom} from "../../../../mobile/src/features/chat/pageSessionId"
import type {StoryScope} from "../../../.storybook/decorators/withAgentaData"
import {
    BUILDER_CHATS,
    BUILDER_PANEL_AGENT,
    PAGE_SESSION,
} from "../../../fixtures/builderLayout/builder-panel"

const noop = () => undefined
const SUBJECT: BuilderSubject = {kind: "agent", id: "story-agent", name: BUILDER_PANEL_AGENT}

/**
 * The builder panel of S07, S08 and S09 at its 440 px width. The header, the new chat, the chip,
 * the ready requests, the recent chats and the history are the panel's own components; the
 * composer frame stands in for the production composer, which needs a live conversation.
 */
const BuilderPanelFrame = ({projectId, view}: {projectId: string; view: "new" | "history"}) => {
    const t = useT(builderPanelCatalog)
    const [search, setSearch] = useState("")
    const rows = BUILDER_CHATS.filter((row) =>
        row.name?.toLowerCase().includes(search.trim().toLowerCase()),
    )
    return (
        <div
            data-testid="builder-panel-story"
            className="flex h-[860px] w-[440px] flex-col border-0 border-l border-solid border-colorBorderSecondary bg-background"
        >
            <BuilderHeader
                title={t("builder.panel.newChat")}
                sessionId={null}
                menuRows={BUILDER_CHATS.slice(0, 5)}
                onOpenChat={noop}
                onOpenHistory={noop}
                onNewChat={noop}
            />
            {view === "history" ? (
                <ChatHistoryList
                    rows={rows}
                    pending={false}
                    searching={false}
                    retrying={false}
                    failed={false}
                    search={search}
                    onSearch={setSearch}
                    onRetry={noop}
                    onOpen={noop}
                    emptyText={t("builder.panel.noChatsYet")}
                    onNewChat={noop}
                />
            ) : (
                <div className="flex min-h-0 flex-1 flex-col justify-end gap-4 overflow-y-auto p-3">
                    <NewChatIntro subject={SUBJECT} />
                    <div className="flex flex-col gap-2 rounded-xl p-3 ring-1 ring-inset ring-colorBorderSecondary">
                        <ContextChip projectId={projectId} subject={SUBJECT} />
                        <span className="text-sm text-colorTextTertiary">
                            {t("builder.panel.placeholder")}
                        </span>
                    </div>
                    <QuickActions subject={SUBJECT} onPick={noop} />
                    <RecentChats
                        rows={BUILDER_CHATS}
                        failed={false}
                        retrying={false}
                        onRetry={noop}
                        onOpen={noop}
                        onViewAll={noop}
                    />
                </div>
            )}
        </div>
    )
}

const meta = {
    title: "BuilderLayout/builder-panel/Builder panel",
    component: BuilderPanelFrame,
    parameters: {
        layout: "centered",
        agenta: {
            args: (scope: StoryScope) => ({projectId: scope.projectId}),
            atoms: [[pageSessionIdAtom, PAGE_SESSION.id]],
            queries: (scope: StoryScope) => [
                [["session-stream", scope.projectId, PAGE_SESSION.id], {name: PAGE_SESSION.name}],
            ],
        },
    },
    args: {projectId: "", view: "new"},
} satisfies Meta<typeof BuilderPanelFrame>

export default meta
type Story = StoryObj<typeof meta>

/** S07: a new chat with the chip, the four ready requests and three recent chats. */
export const NewChat: Story = {}

/** S09: the chat history with its search. */
export const ChatHistory: Story = {args: {view: "history"}}
