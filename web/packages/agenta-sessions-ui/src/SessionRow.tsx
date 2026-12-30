import {memo, type ReactNode, type Ref} from "react"

import {useT} from "@agenta/i18n"
import sessionsRowsCatalog from "@agenta/i18n/catalogs/sessions.rows"
import {pendingGateLabel, type SessionRowVm} from "@agenta/sessions/row"
import {timeAgo} from "@agenta/shared/utils"
import {DotsIcon} from "@agenta/ui/icons"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@agenta/ui/ui"
import clsx from "clsx"

import InlineRenameInput from "./InlineRenameInput"
import {isMenuDivider, type SessionMenuEntry} from "./menu"
import {SessionAgentName} from "./SessionAgentName"
import {SessionAutomationKind} from "./SessionAutomationKind"
import {SessionPinButton} from "./SessionPinButton"
import {SessionStatusIcon} from "./SessionStatusIcon"
import {useDeferredMenuSelect, type MenuSelect} from "./useDeferredMenuSelect"
import type {InlineRename} from "./useInlineRename"

export interface SessionRowProps {
    row: SessionRowVm
    /** Off on an agent-scoped list, where every row names the same agent. */
    showAgent?: boolean
    /**
     * Web reveals the pin on hover; touch has no hover, so a touch surface turns this off and
     * the actions stay visible. Baked-in hover styling would hand mobile a dead control.
     */
    revealActionsOnHover?: boolean
    /** Replaces the built-in agent name — e.g. a surface that links the agent. */
    renderAgent?: (agentId: string | null) => ReactNode
    /** The app's verbs for this row, in the neutral shape. No items → no kebab. */
    menuItems?: SessionMenuEntry[]
    /** The kebab: the control a rename gives the focus back to. */
    menuRef?: Ref<HTMLButtonElement>
    /** Runs the verb; a returned function is deferred until the menu closes. */
    onMenuSelect?: MenuSelect
    /**
     * The row's rename-in-place state, owned by the caller so the kebab and the right-click menu
     * that wraps the row drive the same edit. Absent, the title is never editable.
     */
    rename?: InlineRename
    onOpen?: () => void
    onTogglePin?: (sessionId: string) => void
}

const SessionRowImpl = ({
    row,
    showAgent = true,
    revealActionsOnHover = true,
    renderAgent,
    menuItems,
    menuRef,
    onMenuSelect,
    rename,
    onOpen,
    onTogglePin,
}: SessionRowProps) => {
    const t = useT(sessionsRowsCatalog)
    const openable = Boolean(row.agentId && onOpen)
    const menuHasPin = Boolean(menuItems?.some((entry) => "key" in entry && entry.key === "pin"))
    const handleOpen = () => {
        if (openable) onOpen?.()
    }
    // The kebab honours the same close handoff the right-click menu does, so "Rename" opens the
    // editor from either one.
    const {handleSelect, handleCloseAutoFocus} = useDeferredMenuSelect(onMenuSelect)

    return (
        // A plain container, not an ARIA button: descendants of a button role are
        // presentational, which would hide the pin, menu and agent slot from AT. The click
        // here is a pointer convenience; the TITLE button below is the semantic open action.
        <div
            onClick={handleOpen}
            className={clsx(
                "group flex items-start gap-3 px-2 py-3 border-solid border-0 border-b border-border-muted",
                openable ? "cursor-pointer hover:bg-accent" : "cursor-default",
            )}
        >
            <SessionStatusIcon status={row.status} automation={row.isAutomation} />

            <button
                type="button"
                disabled={!openable}
                onClick={(event) => {
                    event.stopPropagation()
                    handleOpen()
                }}
                className={clsx(
                    "flex-1 min-w-0 flex flex-col gap-1 border-0 bg-transparent p-0 text-left",
                    openable ? "cursor-pointer" : "cursor-default",
                )}
            >
                <span className="flex w-full min-w-0 items-center gap-2">
                    {rename?.renaming ? (
                        <span
                            className="min-w-0 flex-1"
                            // The title is inside the row's open button; a press on the input
                            // must edit, not open the session.
                            onClick={(event) => {
                                event.preventDefault()
                                event.stopPropagation()
                            }}
                        >
                            <InlineRenameInput
                                rename={rename}
                                className="h-5 w-full min-w-0 rounded border border-solid border-border bg-background px-1 text-label leading-5 text-foreground outline-none [font-family:inherit] focus-ring-field"
                            />
                        </span>
                    ) : (
                        <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">
                            {row.title}
                        </span>
                    )}
                    {row.automation ? <SessionAutomationKind kind={row.automation.kind} /> : null}
                </span>
                {/* `leading-4` on the subtitle is load-bearing: an arbitrary `text-label` emits a
                    font-size and NO line-height, so the line box fell through to whatever the host
                    app's base layer left on this button — `normal` (~15.7px) where preflight is off,
                    19.5px where it is on. That rendered the same row at two different heights in the
                    two apps. 16px states it once, and matches the height oss already renders. */}
                {row.subtitle ? (
                    <span className="w-full truncate text-label leading-4 text-muted-foreground">
                        {row.subtitle}
                    </span>
                ) : null}
            </button>

            {/* h-5 = the title's line box, so the trailing controls centre on the TITLE rather
                than on a row whose height the subtitle decides. */}
            <div className="flex h-5 shrink-0 items-center gap-3">
                {row.status.chipLabel ? (
                    <span
                        className={clsx(
                            "shrink-0 rounded-sm px-1.5 py-0.5 text-caption leading-none",
                            row.status.chipClassName,
                        )}
                    >
                        {pendingGateLabel(row.pending?.kinds)}
                    </span>
                ) : null}

                {/* Hidden below `sm`. These two reserved 160+96px out of a ~360px phone row, and
                    the title is the only flexible thing in it, so it absorbed the whole deficit
                    and rendered at ZERO width: every session with the same agent became an
                    identical "Test agent · 7m ago" row. The title is the row's identity, so on a
                    phone it gets the width and the agent column stands down; the timestamp keeps
                    its slot but sizes to content. Fixed widths return at `sm`, where they buy the
                    column alignment they exist for. */}
                {showAgent ? (
                    <span className="hidden shrink-0 truncate sm:inline sm:w-40">
                        {renderAgent ? (
                            renderAgent(row.agentId)
                        ) : (
                            <SessionAgentName agentId={row.agentId} />
                        )}
                    </span>
                ) : null}

                <span className="shrink-0 text-right text-meta text-muted-foreground sm:w-24">
                    {row.activityAt ? timeAgo(Date.parse(row.activityAt)) : "—"}
                </span>

                {/* Phone-hidden because the "..." menu carries Pin/Unpin, but only where it
                    actually does: `menuItems` is optional and need not include that entry. */}
                {onTogglePin ? (
                    <SessionPinButton
                        pinned={row.isPinned}
                        onToggle={() => onTogglePin(row.id)}
                        revealOnHover={revealActionsOnHover}
                        className={menuHasPin ? "hidden sm:block" : undefined}
                    />
                ) : null}

                {menuItems?.length ? (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                ref={menuRef}
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("sessions.rows.sessionActions")}
                                // The pin's hit extender: 24px is under the touch guideline.
                                className="relative shrink-0 after:absolute after:inset-[-10px] after:content-[''] [@media(hover:hover)]:after:inset-[-4px]"
                                onClick={(event) => event.stopPropagation()}
                            >
                                <DotsIcon />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                            align="end"
                            onClick={(event) => event.stopPropagation()}
                            onCloseAutoFocus={handleCloseAutoFocus}
                        >
                            {menuItems.map((entry, index) =>
                                isMenuDivider(entry) ? (
                                    <DropdownMenuSeparator key={`divider-${index}`} />
                                ) : (
                                    <DropdownMenuItem
                                        key={entry.key}
                                        disabled={entry.disabled}
                                        variant={entry.danger ? "destructive" : "default"}
                                        onSelect={(event) => {
                                            event.stopPropagation()
                                            handleSelect(entry.key)
                                        }}
                                    >
                                        {entry.icon ? (
                                            <span className="flex shrink-0 items-center">
                                                {entry.icon}
                                            </span>
                                        ) : null}
                                        {entry.label}
                                    </DropdownMenuItem>
                                ),
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : null}
            </div>
        </div>
    )
}

export const SessionRow = memo(SessionRowImpl)
