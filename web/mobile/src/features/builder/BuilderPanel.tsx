import {memo, type MutableRefObject} from "react"

import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {userAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"

import {BuilderChat} from "./BuilderChat"
import {BuilderPaneViews} from "./BuilderPaneViews"
import {subjectKey, type BuilderSubject} from "./pageContext"
import {BuilderComposerLoading} from "./states/BuilderComposerLoading"
import {BuilderPanelLoading} from "./states/BuilderPanelLoading"
import {ContextChipLoading} from "./states/ContextChipLoading"

export interface BuilderPanelProps {
    /** What the builder chat is about: the agent, skill or automation of the screen, or its list. */
    subject: BuilderSubject
    workspaceId: string
    projectId: string
    /** Closes the pane from the phone header's back arrow. */
    onClose: () => void
    /** The Builder page on the chat that shows, for the pane bar; null while the panel picks one. */
    onPageHref: (href: string | null) => void
    /** The builder covers the screen: the phone header with its back arrow (M04 to M06). */
    phone?: boolean
    /** The composer takes the focus once it shows (an open from Ask Builder). */
    autoFocus?: boolean
    /** A pane that shows only the Builder: the chat's views open over the chat, held here. */
    viewsRef?: MutableRefObject<PageViewStackGuardApi | null>
}

/**
 * The Builder content of the right pane: a chat with the builder about the subject of the screen.
 * Memoized: the agent layout renders again on every session switch, and a switch to another
 * session of the same agent must render nothing in the builder but the context chip.
 */
export const BuilderPanel = memo(function BuilderPanel({viewsRef, ...props}: BuilderPanelProps) {
    const t = useT(builderPanelCatalog)
    // The chat link is per user: read it only once the user is known.
    const userId = useAtomValue(userAtom)?.id
    // Per user, project and subject: a list subject ("skills") has the same key in every project.
    const chat = userId ? (
        <BuilderChat
            key={`${userId}:${props.projectId}:${subjectKey(props.subject)}`}
            userId={userId}
            {...props}
        />
    ) : (
        <BuilderPanelLoading
            phone={props.phone}
            onClose={props.onClose}
            composer={
                <BuilderComposerLoading
                    placeholder={t("builder.panel.placeholder")}
                    header={<ContextChipLoading />}
                />
            }
        />
    )
    return viewsRef ? <BuilderPaneViews guardRef={viewsRef}>{chat}</BuilderPaneViews> : chat
})
