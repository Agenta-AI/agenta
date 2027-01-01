import {Fragment, useState, type ReactNode} from "react"

import {AgentKindBadge, useAgentActions} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import agentsListCatalog from "@agenta/i18n/catalogs/agents.list"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import {agentVersionHistoryView} from "@agenta/playground-ui/agent-version-history"
import {InlineRenameInput, useDeferredMenuSelect} from "@agenta/sessions-ui"
import {SimpleTooltip} from "@agenta/ui/composed"
import {
    DotsIcon,
    CaretDownIcon as CaretDown,
    DownloadSimpleIcon as DownloadSimple,
    PencilSimpleIcon as PencilSimple,
} from "@agenta/ui/icons"
import {BottomSheetMenu} from "@agenta/ui/phone"
import {cn, LIFT} from "@agenta/ui/styles"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    LiftScope,
} from "@agenta/ui/ui"
import {useViewOpener} from "@agenta/ui/view-stack"
import {Archive, ArrowCircleUpIcon, ClockCounterClockwise} from "@phosphor-icons/react"

import {useOpenAgentExport} from "../agents/agentExportState"
import {useAgentInlineRename} from "../agents/useAgentInlineRename"
import {useProjectPermission} from "../context/useProjectPermission"

import {LeaveWhenArchived} from "./LeaveWhenArchived"

export interface AgentMenuEntry {
    key: string
    label: ReactNode
    /** Each menu sizes it: 16 px in the desktop menu, 18 px in the phone sheet. */
    icon: ReactNode
    disabled?: boolean
    /** Last, after a line, in the destructive colour. */
    destructive?: boolean
    onSelect: () => void
}

/** The agent's own menu, on its name in the session header or on a "···" beside a page's title. */
export const AgentMenu = ({
    agentId,
    name,
    projectId,
    base,
    trigger = "name",
    update,
    phone = false,
    phoneTrigger,
    leadingEntries = [],
}: {
    agentId: string
    name: string
    projectId: string
    /** The project URL: an archived agent leaves for its Agents list. */
    base: string
    /** "more": a "···" button, on a page whose title is not the agent's name. */
    trigger?: "name" | "more"
    /** Moves to the agent's latest version. Only while a newer one exists. */
    update?: () => void
    phone?: boolean
    /** Replaces the phone trigger (the name), so the sheet can open from a More button. */
    phoneTrigger?: ReactNode
    /** Entries before the agent's own ones in the phone sheet. */
    leadingEntries?: AgentMenuEntry[]
}) => {
    const t = useT(agentLayoutHeaderCatalog)
    const canEdit = useProjectPermission(projectId, "edit_workflows")
    const actions = useAgentActions()
    const {open: openView, dialog} = useViewOpener()
    const openExport = useOpenAgentExport()
    const target = {id: agentId, name}
    // Set when the person picks Archive. The confirmation and the request belong to the shared
    // agent actions, so the menu learns the result from the agent list.
    const [archiveAskedFor, setArchiveAskedFor] = useState<string | null>(null)
    const [sheetOpen, setSheetOpen] = useState(false)
    // Desktop renames in place: the name becomes a field where it stands.
    const tAgents = useT(agentsListCatalog, uiControlsCatalog)
    const moreLabel = tAgents("ui.controls.moreActions")
    // The field mounts after the menu closes, so the menu's focus return does not blur it.
    const {
        rename: inline,
        triggerRef,
        startFromMenu,
        handleCloseAutoFocus,
    } = useAgentInlineRename({id: agentId, name})
    const openHistory = () =>
        void openView(agentVersionHistoryView, {workflowId: agentId}, {kind: "project"})
    // The view takes the focus, so it opens after the menu closes too.
    const historyFromMenu = useDeferredMenuSelect(() => openHistory)
    const more = trigger === "more"
    const entries: AgentMenuEntry[] = [
        ...(update
            ? [
                  {
                      key: "update",
                      label: t("agentLayout.header.updateToLatest"),
                      icon: <ArrowCircleUpIcon />,
                      onSelect: update,
                  },
              ]
            : []),
        {
            key: "history",
            label: t("agentLayout.header.history"),
            icon: <ClockCounterClockwise />,
            onSelect: phone ? openHistory : () => historyFromMenu.handleSelect("history"),
        },
        ...(canEdit
            ? [
                  {
                      key: "rename",
                      label: t("agentLayout.header.rename"),
                      icon: <PencilSimple />,
                      onSelect: () => (phone || more ? actions.rename(target) : startFromMenu()),
                  },
              ]
            : []),
        {
            key: "export",
            label: t("agentLayout.header.exportAgent"),
            icon: <DownloadSimple />,
            onSelect: () => openExport({agentId, name, base}),
        },
        ...(canEdit
            ? [
                  {
                      key: "archive",
                      label: t("agentLayout.header.archiveAgent"),
                      icon: <Archive />,
                      destructive: true,
                      onSelect: () => {
                          setArchiveAskedFor(agentId)
                          actions.remove(target)
                      },
                  },
              ]
            : []),
    ]
    const leave =
        archiveAskedFor === agentId ? <LeaveWhenArchived agentId={agentId} base={base} /> : null
    if (phone) {
        return (
            <>
                {leave}
                {dialog}
                {/* The trigger is a div with the button role: the identity renders block
                    elements, which a <button> may not hold. It starts 4 px after the menu
                    button; the header row's gap is 2 px. */}
                <LiftScope phone>
                    <BottomSheetMenu
                        open={sheetOpen}
                        onOpenChange={setSheetOpen}
                        title={name}
                        items={[...leadingEntries, ...entries]}
                        trigger={
                            phoneTrigger ??
                            (more ? (
                                <Button variant="ghost" size="icon-sm" aria-label={moreLabel}>
                                    <DotsIcon aria-hidden />
                                </Button>
                            ) : (
                                <div
                                    role="button"
                                    tabIndex={0}
                                    aria-haspopup="dialog"
                                    className=" ml-0.5 box-border flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-foreground outline-none active:bg-secondary focus-visible:bg-secondary"
                                    onKeyDown={(event) => {
                                        if (event.key !== "Enter" && event.key !== " ") return
                                        event.preventDefault()
                                        setSheetOpen(true)
                                    }}
                                >
                                    <AgentKindBadge workflowId={agentId} editable={false} />
                                    <span className="min-w-0 truncate text-label">{name}</span>
                                    <CaretDown
                                        size={14}
                                        aria-hidden
                                        className="shrink-0 text-muted-foreground"
                                    />
                                </div>
                            ))
                        }
                    />
                </LiftScope>
            </>
        )
    }
    return (
        <>
            {leave}
            {dialog}
            {/* The icon (it opens the icon picker), then the name and the arrow as one button. */}
            {more ? null : <AgentKindBadge workflowId={agentId} editable={canEdit} />}
            {inline.renaming ? (
                <InlineRenameInput
                    rename={inline}
                    ariaLabel={tAgents("agents.list.agentName")}
                    className="ml-0.5 box-border h-control-sm w-56 min-w-0 rounded-control-sm border border-solid border-border bg-background px-2 text-btn-sm font-medium text-foreground outline-none [font-family:inherit] focus-ring-field"
                />
            ) : (
                <DropdownMenu>
                    {/* The full name on hover: a narrow column cuts it first. */}
                    <SimpleTooltip title={more ? moreLabel : name}>
                        <DropdownMenuTrigger asChild ref={triggerRef}>
                            {more ? (
                                <Button variant="ghost" size="icon-sm" aria-label={moreLabel}>
                                    <DotsIcon aria-hidden />
                                </Button>
                            ) : (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="min-w-0 shrink gap-1.5 px-2 text-foreground"
                                >
                                    <span className={cn("truncate", LIFT.label)}>{name}</span>
                                    <CaretDown
                                        aria-hidden
                                        className="ag-caret size-3.5 shrink-0 text-muted-foreground"
                                    />
                                </Button>
                            )}
                        </DropdownMenuTrigger>
                    </SimpleTooltip>
                    <DropdownMenuContent
                        align={more ? "end" : "start"}
                        className="w-52"
                        onCloseAutoFocus={(event) => {
                            historyFromMenu.handleCloseAutoFocus(event)
                            handleCloseAutoFocus(event)
                        }}
                    >
                        {entries.map((entry) => (
                            <Fragment key={entry.key}>
                                {entry.destructive ? <DropdownMenuSeparator /> : null}
                                <DropdownMenuItem
                                    variant={entry.destructive ? "destructive" : "default"}
                                    disabled={entry.disabled}
                                    onSelect={entry.onSelect}
                                >
                                    {entry.icon}
                                    {entry.label}
                                </DropdownMenuItem>
                            </Fragment>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </>
    )
}
