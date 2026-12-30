import {useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode} from "react"

import {
    AgentEditorContext,
    PhoneSectionsContext,
    usePhoneSectionScreen,
    type AgentConfigScope,
    type AgentEditor,
    type ConfigSectionKey,
    type PhoneSection,
} from "@agenta/entity-ui/drill-in"
import {useT, type CatalogKey} from "@agenta/i18n"
import agentDrivesCatalog from "@agenta/i18n/catalogs/entityUi.agentDrives"
import agentTemplateCatalog from "@agenta/i18n/catalogs/entityUi.agentTemplate"
import secretViewsCatalog from "@agenta/i18n/catalogs/entityUi.secretViews"
import {flushAgentAutoCommitAtom, saveAgentEditAtom} from "@agenta/playground/agent-auto-commit"
import {useIsPanePhone} from "@agenta/ui/pane"
import {useSystemBack, ViewStackHost, type ViewSectionCrumb} from "@agenta/ui/view-stack"
import {useSetAtom} from "jotai"
import dynamic from "next/dynamic"

import {PageViewStackGuard, type PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {usePageAskActions} from "../builder/pageAsk"
import {DrillInBridgeProvider} from "../chat/DrillInBridgeProvider"
import {useProjectPermissionState} from "../context/useProjectPermission"

import {StackGuards} from "./StackGuards"

// The channel read loads on its own: its code is not part of the Configuration chunk.
const AgentChannelPresence = dynamic(() => import("./AgentChannelPresence"), {ssr: false})

/** The section of the Agent tab that a view belongs to: its name, and its group in the list. */
const VIEW_SECTIONS: Record<
    string,
    | {
          key: ConfigSectionKey
          title: CatalogKey<
              typeof agentTemplateCatalog | typeof secretViewsCatalog | typeof agentDrivesCatalog
          >
      }
    | undefined
> = {
    integrations: {key: "tools", title: "entityUi.agentTemplate.integrations"},
    mcp: {key: "mcp", title: "entityUi.agentTemplate.mcpServers"},
    skills: {key: "skills", title: "entityUi.agentTemplate.skills"},
    secrets: {key: "secrets", title: "entityUi.secretViews.secrets"},
    subagents: {key: "subagents", title: "entityUi.agentTemplate.subagents"},
    volumes: {key: "drives", title: "entityUi.agentDrives.drives"},
}

/** On a phone, the section shown as its own screen and the way back to the rows. */
interface PhoneSectionScreen {
    shown: PhoneSection | null
    close: () => void
}

/** The agent's configuration pane, shared by the session panel, the builder page and the Configuration page. */
export const AgentConfigHost = ({
    agentId,
    revisionId,
    projectId,
    readChannels,
    rootTitle,
    sectionScreen: pageSectionScreen,
    shown = true,
    onWorkflowRevisionCommitted,
    guardRef,
    scope,
    children,
}: {
    agentId: string
    /** Null while the revision loads: the views get no editor. */
    revisionId: string | null
    projectId: string
    /** Read whether the agent answers in a channel (the Agent tab warns about personal accounts). */
    readChannels: boolean
    /** The first crumb; on a phone a shown section's title takes its place. */
    rootTitle: string
    /** The phone section screen, when the container draws its header itself (a page). */
    sectionScreen?: ReturnType<typeof usePhoneSectionScreen>
    /** The pane is on screen: only then is a section screen a level of the browser back. */
    shown?: boolean
    /** A commit made in the pane; the container pins the new revision. */
    onWorkflowRevisionCommitted: (revisionId: string) => void
    /** The page's hold on the stack, so it can close the views before it changes the pane. */
    guardRef?: MutableRefObject<PageViewStackGuardApi | null>
    /** What the pane may show and change, for an agent whose code owns part of it (the builder). */
    scope?: AgentConfigScope
    children: (section: PhoneSectionScreen) => ReactNode
}) => {
    // On a phone the Agent tab is a list of rows, and a row opens its section as a screen.
    const phone = useIsPanePhone()
    // Editing stays open while the check is in flight, so editors do not see it lock and unlock.
    const editAccess = useProjectPermissionState(projectId, "edit_workflows")
    const readOnly = !editAccess.pending && !editAccess.allowed
    // A channel run has no person: integrations that use each person's own account warn.
    const [hasChannel, setHasChannel] = useState<boolean | undefined>(undefined)
    // Auto-save moves the revision under a caller that keeps an old editor (an Undo toast).
    const currentRevision = useRef(revisionId)
    useEffect(() => {
        currentRevision.current = revisionId
    }, [revisionId])
    const flushAutoCommit = useSetAtom(flushAgentAutoCommitAtom)
    const saveEdit = useSetAtom(saveAgentEditAtom)
    const editor = useMemo<AgentEditor | null>(
        () =>
            revisionId
                ? {
                      revisionId,
                      readOnly,
                      hasChannel,
                      currentRevisionId: () => currentRevision.current ?? revisionId,
                      saveDraft: () =>
                          flushAutoCommit({revisionId: currentRevision.current ?? revisionId}),
                      saveEdit: (write) =>
                          saveEdit({revisionId: currentRevision.current ?? revisionId, write}),
                      ...(scope ? {scope} : {}),
                  }
                : null,
        [revisionId, readOnly, hasChannel, scope, flushAutoCommit, saveEdit],
    )
    const t = useT(agentTemplateCatalog, secretViewsCatalog, agentDrivesCatalog)
    const rootRef = useRef<HTMLDivElement>(null)
    const askActions = usePageAskActions()
    // A phone's section is a screen of its own, and the root's name says it.
    const resolveSection = (section: string): ViewSectionCrumb | null => {
        const known = phone ? undefined : VIEW_SECTIONS[section]
        return known
            ? {
                  title: t(known.title),
                  onSelect: () =>
                      // After the closed view has left the root on screen again.
                      requestAnimationFrame(() => showSection(rootRef.current, known.key)),
              }
            : null
    }
    const ownSectionScreen = usePhoneSectionScreen(phone && !pageSectionScreen)
    const sectionScreen = pageSectionScreen ?? ownSectionScreen
    useSystemBack(shown && sectionScreen.shown ? 1 : 0, "section", sectionScreen.close)
    // A hidden pane drops its section screen, so it opens again at its root.
    const closeSection = sectionScreen.close
    useEffect(() => {
        if (!shown) closeSection()
    }, [shown, closeSection])
    return (
        // The bridge holds the stack, so an open view gets the same host parts as the tab's root.
        <DrillInBridgeProvider
            projectId={projectId}
            onWorkflowRevisionCommitted={onWorkflowRevisionCommitted}
        >
            {readChannels ? (
                <AgentChannelPresence agentId={agentId} onChange={setHasChannel} />
            ) : null}
            <AgentEditorContext.Provider value={editor}>
                <PhoneSectionsContext.Provider value={sectionScreen.api}>
                    <ViewStackHost
                        resolveSection={resolveSection}
                        hostActions={askActions}
                        rootTitle={(phone && sectionScreen.shown?.title) || rootTitle}
                        // On a section screen Escape is its back arrow, not a close.
                        onEscapeAtRoot={sectionScreen.shown ? closeSection : undefined}
                    >
                        <StackGuards />
                        {guardRef ? <PageViewStackGuard guardRef={guardRef} /> : null}
                        <div ref={rootRef} className="contents">
                            {children({shown: sectionScreen.shown, close: sectionScreen.close})}
                        </div>
                    </ViewStackHost>
                </PhoneSectionsContext.Provider>
            </AgentEditorContext.Provider>
        </DrillInBridgeProvider>
    )
}

/** Brings a section of the list into view and puts the focus on its first control. */
const showSection = (root: HTMLElement | null, key: ConfigSectionKey) => {
    const section = root?.querySelector<HTMLElement>(`[data-config-section="${key}"]`)
    section?.scrollIntoView({block: "nearest"})
    section?.querySelector<HTMLElement>("button")?.focus({preventScroll: true})
}
