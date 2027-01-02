import {useCallback, useMemo, useState} from "react"

import {sessionStatusAtomFamily} from "@agenta/chat/state"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import chatMobileSessionsCatalog from "@agenta/i18n/catalogs/chat.mobileSessions"
import type {SessionRowVm} from "@agenta/sessions/row"
import {SessionCardList, type SessionAutomationOpeners} from "@agenta/sessions-ui"
import {playgroundInspectorEnabledAtom} from "@agenta/shared/state"
import {CaretDownIcon as CaretDown, MagnifyingGlassIcon as MagnifyingGlass} from "@agenta/ui/icons"
import {BottomSheet} from "@agenta/ui/phone"
import {cn, LIFT} from "@agenta/ui/styles"
import {
    Button,
    GlideList,
    LiftScope,
    MENU_ITEM,
    Popover,
    PopoverContent,
    PopoverTrigger,
    Spinner,
} from "@agenta/ui/ui"
import {useViewOpener} from "@agenta/ui/view-stack"
import {Chats, Plus} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"
import Link from "next/link"
import {useRouter} from "next/router"

import {automationRunView, automationView} from "../automations/automationView"
import {SessionInspectorSheet} from "../chat/SessionInspectorSheet"
import {useStartBlankSession} from "../chat/useStartBlankSession"
import {useSessionRowMenu} from "../sessions/useSessionRowMenu"

import {sessionMenuListArgs, useSessionMenuChildSessions} from "./useAgentSessionOrder"

/** The 16px title of a phone header, moved to where the eye sees its middle in the 44px. */
export const PHONE_TITLE_LIFT = "[translate:0_-0.4px]"

const MENU_ROW = "focus-ring-inset border-0 bg-transparent text-left font-[inherit] text-foreground"

/**
 * The session menu of the session header: latest sessions, New session, Inspect session, Sessions.
 * On a phone the session button opens them in a bottom sheet, and shows the production spinner
 * while a run is active.
 */
export const SessionMenu = ({
    agentId,
    base,
    sessionId,
    title,
    loadFailed,
    onRetry,
    phone = false,
}: {
    agentId: string
    base: string
    sessionId: string
    title: string
    /** The agent's session list failed to load; "New session" still works. */
    loadFailed: boolean
    onRetry: () => void
    phone?: boolean
}) => {
    const t = useT(agentLayoutHeaderCatalog)
    const router = useRouter()
    const {open: openView, dialog: viewDialog} = useViewOpener()
    const [open, setOpen] = useState(false)
    const openers = useMemo<SessionAutomationOpeners>(() => {
        const [, , workspaceId = "", , projectId = ""] = base.split("/")
        return {
            openAutomation: (automationId) => {
                setOpen(false)
                void openView(
                    automationView,
                    {automationId, workspaceId, projectId, place: "pane"},
                    {kind: "project"},
                )
            },
            openDelivery: (runId, row) => {
                setOpen(false)
                void openView(
                    automationRunView,
                    {
                        runId,
                        agentId: row.agentId,
                        automationId: row.automation?.id,
                        workspaceId,
                        projectId,
                    },
                    {kind: "project"},
                )
            },
        }
    }, [base, openView])
    const menu = useSessionRowMenu(base, openers)
    const startBlank = useStartBlankSession(base)
    // "Inspect session" lives in this menu while the debug preference is on; the sheet stays
    // outside the popover, which closes when it opens.
    const tSessions = useT(chatMobileSessionsCatalog)
    const inspectorEnabled = useAtomValue(playgroundInspectorEnabledAtom)
    const [inspecting, setInspecting] = useState(false)
    // `startBlankSession` itself ignores a second start while the first navigation runs.
    const newSession = useCallback(() => {
        setOpen(false)
        startBlank(agentId)
    }, [agentId, startBlank])

    const openRow = (vm: SessionRowVm) => {
        setOpen(false)
        if (vm.id !== sessionId) void router.push(`${base}/sessions/${vm.id}`)
    }
    const running = useAtomValue(sessionStatusAtomFamily(sessionId)) === "running"
    const childSessions = useSessionMenuChildSessions()
    // Shown only while a run is live; an idle session has no mark.
    const runningMark = running ? (
        <span
            aria-hidden
            data-testid="session-status-running"
            className="flex shrink-0 text-muted-foreground"
        >
            <Spinner className="size-3" />
        </span>
    ) : null
    // One list for both widths: menu rows in the popover and the phone sheet; the row menu pins.
    const list = (
        <SessionCardList
            {...sessionMenuListArgs(agentId, childSessions)}
            density="compact"
            tree={childSessions}
            activeRowId={sessionId}
            emptyText=""
            onOpenRow={openRow}
            menuFor={menu.menuFor}
            onMenuSelect={menu.onMenuSelect}
            onRenameRow={menu.onRenameRow}
        />
    )

    const loadError = loadFailed ? (
        <div role="alert" className="flex items-center justify-between gap-2 px-2 py-1 text-meta">
            <span className="text-muted-foreground">{t("agentLayout.header.loadFailed")}</span>
            <Button variant="ghost" size="sm" className="" onClick={onRetry}>
                {t("agentLayout.header.retry")}
            </Button>
        </div>
    ) : null
    const inspector = inspectorEnabled ? (
        <SessionInspectorSheet
            sessionId={sessionId}
            open={inspecting}
            onOpenChange={setInspecting}
        />
    ) : null

    // The menu's own rows under the sessions, the same in the popover and the phone sheet.
    const menuRows = (
        <GlideList className="flex flex-col border-0 border-t border-solid border-border-muted pt-1">
            <button type="button" className={cn(MENU_ITEM, MENU_ROW)} onClick={newSession}>
                <Plus aria-hidden className="text-muted-foreground" />
                {t("agentLayout.header.newSession")}
            </button>
            {inspectorEnabled ? (
                <button
                    type="button"
                    className={cn(MENU_ITEM, MENU_ROW)}
                    onClick={() => {
                        setOpen(false)
                        setInspecting(true)
                    }}
                >
                    <MagnifyingGlass aria-hidden className="text-muted-foreground" />
                    {tSessions("chat.mobileSessions.inspectSession")}
                </button>
            ) : null}
            <Link
                href={`${base}/agents/${agentId}?view=sessions`}
                onClick={() => setOpen(false)}
                className={cn(MENU_ITEM, MENU_ROW, "no-underline")}
            >
                <Chats aria-hidden className="text-muted-foreground" />
                {t("agentLayout.header.sessions")}
            </Link>
        </GlideList>
    )

    if (phone) {
        return (
            <>
                <LiftScope phone>
                    <BottomSheet
                        open={open}
                        onOpenChange={setOpen}
                        title={t("agentLayout.header.sessions")}
                        data-testid="session-sheet"
                        trigger={
                            <button
                                type="button"
                                aria-haspopup="dialog"
                                title={title}
                                className="box-border flex h-8 min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-control-sm border-0 bg-transparent px-2 font-[inherit] text-title text-foreground focus-ring active:bg-secondary"
                            >
                                {runningMark}
                                <span className={cn("truncate", PHONE_TITLE_LIFT)}>{title}</span>
                                <CaretDown
                                    size={14}
                                    aria-hidden
                                    className="ag-caret shrink-0 text-muted-foreground"
                                />
                            </button>
                        }
                        // Menu rows, no Cancel: a row acts, a tap outside closes (as BottomSheetMenu).
                        hideClose
                    >
                        {loadError}
                        <div className="flex flex-col gap-1 px-2">
                            {list}
                            {menuRows}
                        </div>
                    </BottomSheet>
                </LiftScope>
                {inspector}
                {viewDialog}
            </>
        )
    }

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                {/* The agent trigger's twin: ghost, 6px gaps, one caret; the session reads quieter. */}
                <Button
                    variant="ghost"
                    size="sm"
                    className="min-w-36 max-w-60 shrink gap-1.5 px-2 font-normal text-muted-foreground hover:text-foreground aria-expanded:text-foreground"
                    title={title}
                >
                    {runningMark}
                    <span className={cn("truncate", LIFT.label)}>{title}</span>
                    <CaretDown aria-hidden className="ag-caret size-3.5 shrink-0" />
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="flex w-80 flex-col gap-1 p-1">
                {loadError}
                {/* No reserved gutter: the session rows span the same width as the menu rows. */}
                <div className="bg-popover max-h-80 min-h-0 overflow-y-auto">{list}</div>
                {menuRows}
            </PopoverContent>
            {inspector}
            {viewDialog}
        </Popover>
    )
}
