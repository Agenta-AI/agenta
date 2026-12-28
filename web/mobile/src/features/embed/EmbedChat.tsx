import {useMemo, useState, type RefObject} from "react"

import {
    ApprovalDock,
    DockFeaturesProvider,
    DockStack,
    useApprovalDockIdentity,
    useApprovalDockKey,
} from "@agenta/chat/dock"
import {useT} from "@agenta/i18n"
import chatDockCatalog from "@agenta/i18n/catalogs/chat.dock"

import {getApiUrl} from "@/lib/env"

import {createEmbedClient} from "./embedClient"
import {EmbedComposer} from "./EmbedComposer"
import type {EmbedAppearance} from "./embedConfig"
import {EmbedConversationList} from "./EmbedConversationList"
import {EmbedGreeting} from "./EmbedGreeting"
import {EmbedHeader} from "./EmbedHeader"
import {EmbedTranscript} from "./EmbedTranscript"
import {EmbedLoading} from "./states/EmbedLoading"
import {EmbedNotice} from "./states/EmbedNotice"
import {EmbedUnavailable} from "./states/EmbedUnavailable"
import {useEmbedConversation} from "./useEmbedConversation"
import type {HostDetails} from "./useEmbedVisitor"

/** One visitor's chat: header, the open conversation or the list, approvals and the composer. */
export const EmbedChat = ({
    embedId,
    appearance,
    visitorKey,
    host,
}: {
    embedId: string
    appearance: EmbedAppearance
    visitorKey: string
    host: RefObject<HostDetails>
}) => {
    const client = useMemo(
        () => createEmbedClient({apiUrl: getApiUrl(), embedId, visitorKey}),
        [embedId, visitorKey],
    )
    const chat = useEmbedConversation({client, embedId, visitorKey, host})
    const tDock = useT(chatDockCatalog)
    // One step at a time: the server takes an answer for one step only.
    const approvals = useMemo(
        () => (chat.openApproval ? [chat.openApproval] : []),
        [chat.openApproval],
    )
    const approvalIdentity = useApprovalDockIdentity(approvals)
    const approvalKey = useApprovalDockKey(approvals)
    const [listOpen, setListOpen] = useState(false)

    if (chat.unavailable) return <EmbedUnavailable />

    const empty = chat.messages.length === 0
    const canStartNew = Boolean(chat.current) && !chat.switching
    const newChat = () => {
        chat.newChat()
        setListOpen(false)
    }
    let body
    if (listOpen) {
        body = (
            <EmbedConversationList
                conversations={chat.conversations}
                currentSessionId={chat.viewing?.session_id ?? null}
                canStartNew={canStartNew}
                onNewChat={newChat}
                onOpen={(conversation) => {
                    chat.reopen(conversation)
                    setListOpen(false)
                }}
            />
        )
    } else if (chat.loading) {
        body = <EmbedLoading />
    } else {
        body = (
            <EmbedTranscript
                key={chat.viewing?.session_id ?? "new"}
                messages={chat.messages}
                sessionId={chat.viewing?.session_id ?? embedId}
                running={chat.running || chat.waitingForReply}
                waitingOnUser={chat.pendingApprovals.length > 0}
                resuming={chat.answering}
                fileBlob={chat.fileBlob}
                greeting={
                    empty ? (
                        <EmbedGreeting
                            appearance={appearance}
                            disabled={chat.switching}
                            onStarter={(text) => void chat.send(text, [])}
                        />
                    ) : null
                }
            />
        )
    }

    return (
        <>
            <EmbedHeader
                appearance={appearance}
                listOpen={listOpen}
                canStartNew={canStartNew}
                hasHistory={chat.conversations.length > 0}
                onToggleList={() => setListOpen((open) => !open)}
                onNewChat={newChat}
            />
            <div className="flex min-h-0 grow flex-col">{body}</div>
            {approvals.length > 0 && !listOpen && !chat.switching ? (
                <div className="px-3 pb-2">
                    {/* A visitor edits no agent: no Always allow. */}
                    <DockFeaturesProvider features={{alwaysAllow: false}}>
                        <DockStack
                            key={chat.approvalRound}
                            entries={[
                                {
                                    key: approvalKey,
                                    asks: approvals.map((approval) => approval.approvalId),
                                    kind: "approval",
                                    name: approvalIdentity.name,
                                    mark: approvalIdentity.mark,
                                    status: tDock("chat.dock.statusApproval"),
                                    render: () => (
                                        <ApprovalDock
                                            approvals={approvals}
                                            respond={chat.answerApproval}
                                            respondAll={(ids, approved) =>
                                                chat.answerApproval(ids[0], approved)
                                            }
                                            access={{kind: "can-answer"}}
                                            composerHasDraft={false}
                                        />
                                    ),
                                },
                            ]}
                        />
                    </DockFeaturesProvider>
                </div>
            ) : null}
            {chat.notice ? <EmbedNotice text={chat.notice} onDismiss={chat.dismissNotice} /> : null}
            {/* Hidden, not unmounted by the list, so a draft survives a look at the list. */}
            <div className={listOpen ? "hidden" : "contents"}>
                <EmbedComposer
                    disabled={chat.switching}
                    placeholder={`Message ${appearance.name}`}
                    onSend={chat.send}
                />
            </div>
        </>
    )
}
