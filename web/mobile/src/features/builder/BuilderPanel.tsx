import {memo} from "react"

import {userAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import {ChatLoading} from "../chat/states/ChatStates"

import {BuilderChat} from "./BuilderChat"
import {subjectKey, type BuilderSubject} from "./pageContext"

export interface BuilderPanelProps {
    /** What the builder chat is about: the agent, skill or automation of the screen, or its list. */
    subject: BuilderSubject
    workspaceId: string
    projectId: string
    /** Closes the pane: Close on a wide window, the back arrow on a phone. */
    onClose: () => void
    /** Draws Close on a wide window; off where the page's own icon closes the pane. */
    showClose?: boolean
    /** The builder covers the screen: the phone header with its back arrow (M04 to M06). */
    phone?: boolean
    /** The header's expand fills the page with the pane; a phone has none. */
    expand?: {full: boolean; onToggle: () => void}
    /** The composer takes the focus once it shows (an open from Ask Builder). */
    autoFocus?: boolean
}

/**
 * The Builder content of the right pane: a chat with the builder about the subject of the screen.
 * Memoized: the agent layout renders again on every session switch, and a switch to another
 * session of the same agent must render nothing in the builder but the context chip.
 */
export const BuilderPanel = memo(function BuilderPanel(props: BuilderPanelProps) {
    // The chat link is per user: read it only once the user is known.
    const userId = useAtomValue(userAtom)?.id
    // Per user, project and subject: a list subject ("skills") has the same key in every project.
    return userId ? (
        <BuilderChat
            key={`${userId}:${props.projectId}:${subjectKey(props.subject)}`}
            userId={userId}
            {...props}
        />
    ) : (
        <ChatLoading />
    )
})
