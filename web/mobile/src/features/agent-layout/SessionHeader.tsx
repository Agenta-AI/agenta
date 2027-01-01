import {useCallback, useState, type ReactNode} from "react"

import {AgentMark} from "@agenta/chat/dock"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import chatMobileScreenCatalog from "@agenta/i18n/catalogs/chat.mobileScreen"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import {agentNameAtomFamily} from "@agenta/navigation/sidebar"
import {useAgentVersionFollow} from "@agenta/playground-ui/agent-version-history"
import {getShortcut, shortcutAria, shortcutFaces} from "@agenta/shared/utils"
import {BuilderIcon} from "@agenta/ui/agent-icon"
import {SimpleTooltip} from "@agenta/ui/composed"
import {DotsIcon, SlidersHorizontalIcon as SlidersHorizontal} from "@agenta/ui/icons"
import {PaneSaveIndicator, usePaneFeatures} from "@agenta/ui/pane"
import {KeyboardShortcutsSheet, useShortcutsSheetHotkey} from "@agenta/ui/shortcuts"
import {cn, LIFT} from "@agenta/ui/styles"
import {Button} from "@agenta/ui/ui"
import {Folder, LockSimpleIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {PageTitle} from "@/components/PageTitle"
import {sharingCopy} from "@/lib/sharingCopy"
import {useIsNarrower} from "@/lib/useIsNarrower"

import {AgentAccessButton} from "../agents/AgentAccessButton"
import {heldCommitAtomFamily} from "../chat/selectedRevision"
import {SessionSharingControl} from "../chat/SessionSharingControl"
import {useSessionHeader} from "../chat/useSessionHeader"
import {NavDrawer} from "../nav/NavDrawer"
import {useInsetLayout} from "../nav/useInsetLayout"

import {AgentMenu, type AgentMenuEntry} from "./AgentMenu"
import {useAgentPanel} from "./agentPanelContext"
import type {PanelContent} from "./agentPanelState"
import {BackToCallingSession} from "./BackToCallingSession"
import {MoreSheet} from "./MoreSheet"
import {PHONE_TITLE_LIFT, SessionMenu} from "./SessionMenu"
import {useAgentSessionOrder} from "./useAgentSessionOrder"
import {useCallingSession} from "./useCallingSession"
import {useConfigSaveStatus} from "./useConfigSaveStatus"

/** The header's icon buttons: the kit's `icon-sm`, the same size as the other header controls. */
const HEADER_ICON_CLASS = "shrink-0 text-muted-foreground"

/** The session tab strip's shortcuts; this screen has no strip, so the sheet leaves them out. */
const TAB_STRIP_SHORTCUTS = ["session.jump", "session.step", "session.close", "session.rename"]

/** A page card of 480px, less its two lines: under it "Shared" is only its icon. */
const SHARED_NAME_MIN = 478

/** The keys of the panel icons, from the shortcuts registry. The Builder has none. */
const PANEL_SHORTCUTS: Partial<Record<PanelContent, string>> = {
    configuration: "panel.config",
    files: "panel.files",
}

interface SessionHeaderProps {
    agentId: string | null
    /** The revision under edit; absent for a session with no turns yet. */
    entityId: string | null
    sessionId: string
    onUpdate: (revisionId: string) => void
    autoUpdate: boolean
    agentHidden: boolean
    workspaceId: string
    projectId: string
}

/**
 * The session header: the agent and its menu, the save status, the session menu, Share and the
 * three panel icons.
 */
export const SessionHeader = ({
    agentId,
    entityId,
    sessionId,
    onUpdate,
    autoUpdate,
    agentHidden,
    workspaceId,
    projectId,
}: SessionHeaderProps) => {
    const t = useT(agentLayoutHeaderCatalog)
    const panel = useAgentPanel()
    const features = usePaneFeatures()
    const base = `/w/${workspaceId}/p/${projectId}`
    const tScreen = useT(chatMobileScreenCatalog)
    const tControls = useT(uiControlsCatalog)
    // By the agent id first, as the sidebar heading reads it: the name is known before the
    // revision loads.
    const name =
        useAtomValue(agentNameAtomFamily(agentId ?? entityId ?? "")) ||
        tScreen("chat.mobileScreen.agent")
    const heldCommit = useAtomValue(heldCommitAtomFamily(sessionId))
    const session = useSessionHeader(projectId, sessionId)
    const calling = useCallingSession(projectId, session.data)
    // The agent's session order: archiving the open session moves to the next one.
    const sessionOrder = useAgentSessionOrder(agentId, sessionId)
    const showAgentActions = Boolean(agentId) && !agentHidden
    // No header button for the shortcuts sheet; `?` still opens it.
    const [shortcutsOpen, setShortcutsOpen] = useState(false)
    useShortcutsSheetHotkey(useCallback(() => setShortcutsOpen(true), []))

    const icon = (content: PanelContent, label: string, glyph: ReactNode) => {
        const shortcut = PANEL_SHORTCUTS[content]
        const chord = shortcut ? getShortcut(shortcut) : undefined
        return (
            <SimpleTooltip title={label} shortcut={chord && shortcutFaces(chord)}>
                <Button
                    id={`agent-panel-icon-${content}`}
                    variant="ghost"
                    size="icon-sm"
                    aria-label={label}
                    aria-keyshortcuts={shortcut ? shortcutAria(shortcut) : undefined}
                    aria-pressed={panel.content === content}
                    className={cn(
                        HEADER_ICON_CLASS,
                        panel.content === content && "bg-accent text-foreground",
                    )}
                    onClick={() => void panel.toggle(content)}
                >
                    {glyph}
                </Button>
            </SimpleTooltip>
        )
    }

    const [narrow, headerRef] = useIsNarrower(SHARED_NAME_MIN)
    const inset = useInsetLayout()
    const shortcuts = (
        <KeyboardShortcutsSheet
            open={shortcutsOpen}
            onOpenChange={setShortcutsOpen}
            omit={TAB_STRIP_SHORTCUTS}
        />
    )
    const {update} = useAgentVersionFollow({
        revisionId: entityId,
        workflowId: agentHidden ? null : agentId,
        onUpdate,
        autoUpdate,
        checkKey: heldCommit ? `${sessionId}:${heldCommit}` : sessionId,
    })
    // The pane's bar shows the save status; with no bar on screen, "Not saved" shows here.
    const saveStatus = useConfigSaveStatus([agentHidden ? null : entityId])
    const saveFailed =
        saveStatus.kind === "failed" && (panel.phone || panel.content === null) ? (
            <PaneSaveIndicator status={saveStatus} />
        ) : null
    const sessionTitle = session.data?.name || t("agentLayout.header.untitledSession")
    const sharing = (
        <SessionSharingControl
            sessionId={sessionId}
            sessionName={session.data?.name ?? ""}
            workspaceId={workspaceId}
            projectId={projectId}
            agentId={agentId}
            buttonClassName={HEADER_ICON_CLASS}
        />
    )

    if (panel.phone) {
        // One 44 px bar on a phone: the menu, the session as the one title, Share and More.
        const panelEntry = (content: PanelContent, label: string, glyph: ReactNode) => ({
            key: content,
            label,
            icon: glyph,
            onSelect: () => void panel.toggle(content),
        })
        const moreEntries: AgentMenuEntry[] = [
            ...(showAgentActions && panel.available.configuration
                ? [
                      panelEntry(
                          "configuration",
                          t("agentLayout.header.configuration"),
                          <SlidersHorizontal />,
                      ),
                  ]
                : []),
            panelEntry("files", t("agentLayout.header.files"), <Folder />),
            ...(showAgentActions && panel.available.builder
                ? [panelEntry("builder", t("agentLayout.header.builder"), <BuilderIcon />)]
                : []),
        ]
        const moreLabel = tControls("ui.controls.moreActions")
        const moreButton = (
            <Button
                id="agent-panel-more"
                variant="ghost"
                size="icon-sm"
                aria-label={moreLabel}
                className={HEADER_ICON_CLASS}
            >
                <DotsIcon aria-hidden />
            </Button>
        )
        return (
            <header
                data-testid="session-header"
                className="box-border flex h-11 min-w-0 shrink-0 items-center gap-1 border-0 border-b border-solid border-border-muted bg-background px-2"
            >
                <PageTitle title={session.data?.name} />
                {shortcuts}
                <NavDrawer workspaceId={workspaceId} projectId={projectId} />
                <BackToCallingSession calling={calling} base={base} iconOnly />
                {calling.kind === "session" ? (
                    <AgentMark workflowId={agentId ?? undefined} size={20} />
                ) : null}
                {agentHidden ? (
                    <LockSimpleIcon
                        size={14}
                        aria-label={sharingCopy.privateAgent}
                        className="shrink-0 text-muted-foreground"
                    />
                ) : null}
                {agentId ? (
                    <SessionMenu
                        phone
                        agentId={agentId}
                        base={base}
                        sessionId={sessionId}
                        title={sessionTitle}
                        loadFailed={sessionOrder.failed}
                        onRetry={sessionOrder.retry}
                    />
                ) : (
                    <span className={cn("truncate px-2 text-title", PHONE_TITLE_LIFT)}>
                        {sessionTitle}
                    </span>
                )}
                {saveFailed}
                <div className="min-w-0 flex-1" />
                {sharing}
                {showAgentActions && agentId ? (
                    <AgentMenu
                        phone
                        agentId={agentId}
                        name={name}
                        projectId={projectId}
                        base={base}
                        update={update}
                        phoneTrigger={moreButton}
                        leadingEntries={moreEntries}
                    />
                ) : (
                    <MoreSheet title={name} trigger={moreButton} items={moreEntries} />
                )}
            </header>
        )
    }

    return (
        <header
            ref={headerRef}
            data-testid="session-header"
            className="box-border flex h-12 shrink-0 items-center gap-2 border-0 border-b border-solid border-border-muted bg-background px-3"
        >
            <PageTitle title={session.data?.name} />
            {shortcuts}
            <NavDrawer workspaceId={workspaceId} projectId={projectId} />
            <BackToCallingSession calling={calling} base={base} />
            {agentHidden ? (
                <span className="flex min-w-0 items-center gap-1.5 text-label">
                    <LockSimpleIcon size={14} aria-hidden className="shrink-0" />
                    <span className={cn("truncate", LIFT.label)}>{sharingCopy.privateAgent}</span>
                </span>
            ) : agentId ? (
                // shrink-[4]: the agent name gives way first; no gap, the name button's 8px padding spaces it from the tile.
                <div className="flex min-w-24 shrink-[4] items-center overflow-hidden">
                    <AgentMenu
                        agentId={agentId}
                        name={name}
                        projectId={projectId}
                        base={base}
                        update={update}
                    />
                </div>
            ) : (
                <span className={cn("truncate text-label", LIFT.label)}>{name}</span>
            )}
            {saveFailed}
            <div className="flex-1" />
            {agentId ? (
                <SessionMenu
                    agentId={agentId}
                    base={base}
                    sessionId={sessionId}
                    title={sessionTitle}
                    loadFailed={sessionOrder.failed}
                    onRetry={sessionOrder.retry}
                />
            ) : null}
            {/* A 1px line sets the session picker off from Share and the panel icons. */}
            <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
            <div className="flex shrink-0 items-center gap-1">
                {showAgentActions && agentId && features.accessButton ? (
                    <AgentAccessButton
                        iconOnly={inset && narrow}
                        agentId={agentId}
                        workspaceId={workspaceId}
                        projectId={projectId}
                        onOpenChannels={() => {
                            panel.setConfigTab("channels")
                            if (panel.content !== "configuration")
                                void panel.toggle("configuration")
                        }}
                    />
                ) : null}
                {sharing}
                {showAgentActions && panel.available.configuration
                    ? icon(
                          "configuration",
                          t("agentLayout.header.configuration"),
                          <SlidersHorizontal className="size-4" />,
                      )
                    : null}
                {icon("files", t("agentLayout.header.files"), <Folder className="size-4" />)}
                {showAgentActions && panel.available.builder
                    ? icon(
                          "builder",
                          t("agentLayout.header.builder"),
                          <BuilderIcon className="size-4" />,
                      )
                    : null}
            </div>
        </header>
    )
}
