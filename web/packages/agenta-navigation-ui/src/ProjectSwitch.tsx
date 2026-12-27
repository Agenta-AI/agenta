import {useCallback, useState} from "react"

import {useT} from "@agenta/i18n"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import {IconTile} from "@agenta/ui/composed"
import {MENU_ITEM, Popover, PopoverContent, PopoverTrigger, cn} from "@agenta/ui/ui"
import {CaretDown, Check} from "@phosphor-icons/react"

export interface SwitcherEntry {
    key: string
    name: string
    isActive: boolean
    onSelect: () => void
}

/** One soft data colour per first letter, so a project or an organization keeps its colour. */
const MARK_TINTS = [
    "bg-data-1/15 text-data-1",
    "bg-data-2/15 text-data-2",
    "bg-data-3/15 text-data-3",
    "bg-data-4/15 text-data-4",
    "bg-data-5/15 text-data-5",
    "bg-data-6/15 text-data-6",
] as const

const EntryMark = ({name}: {name: string}) => {
    const letter = name.trim().charAt(0).toUpperCase() || "?"
    const tint = MARK_TINTS[letter.charCodeAt(0) % MARK_TINTS.length]
    return (
        <IconTile size={20} className={cn("shrink-0", tint)}>
            {letter}
        </IconTile>
    )
}

const EntryRow = ({entry, close}: {entry: SwitcherEntry; close: () => void}) => (
    <button
        type="button"
        className={cn(
            MENU_ITEM,
            "shrink-0 border-0 bg-transparent text-left text-foreground [font-family:inherit] transition-colors hover:bg-accent focus-ring-inset",
            // Chromium only; elsewhere the list opens at the top.
            entry.isActive && "[scroll-initial-target:nearest]",
        )}
        onClick={() => {
            close()
            if (!entry.isActive) entry.onSelect()
        }}
    >
        <EntryMark name={entry.name} />
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        {entry.isActive ? <Check className="size-4 shrink-0 text-foreground" /> : null}
    </button>
)

export interface ProjectSwitchProps {
    /** The current project's name, the button's text. */
    label: string
    /** The organization's name, for the menu's "Projects in {org}" caption. */
    orgLabel: string
    /** The organization's projects; the active one carries the check. */
    projects: SwitcherEntry[]
    /** Where the menu portals; a drawer passes an element inside its sheet. */
    panelContainer?: HTMLElement | null
    className?: string
}

const FOCUS_RING = "outline-none focus-ring"

/**
 * The project name as a switch, for a group heading: the name and a caret open the sidebar
 * switcher's project panel (its caption and its list). Picking a project is the host's move.
 */
export const ProjectSwitch = ({
    label,
    orgLabel,
    projects,
    panelContainer,
    className,
}: ProjectSwitchProps) => {
    const t = useT(navigationCatalog)
    const [open, setOpen] = useState(false)
    const close = useCallback(() => setOpen(false), [])
    return (
        <Popover open={open} onOpenChange={setOpen} modal={false}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    data-project-switch
                    className={cn(
                        "flex min-w-0 cursor-pointer items-center gap-1 rounded border-0 bg-transparent p-0 font-[inherit] text-inherit hover:text-foreground",
                        FOCUS_RING,
                        className,
                    )}
                >
                    <span className="truncate">{label}</span>
                    <CaretDown size={12} className="ag-caret shrink-0" />
                </button>
            </PopoverTrigger>
            <PopoverContent
                container={panelContainer}
                onOpenAutoFocus={(event) => event.preventDefault()}
                side="bottom"
                align="start"
                className="w-popover-sm overflow-hidden p-0"
            >
                <div className="flex flex-col p-1">
                    <div className="truncate px-2 py-1.5 text-meta font-medium text-muted-foreground">
                        {t("navigation.projectMenu.projectsIn", {organization: orgLabel})}
                    </div>
                    {/* About seven rows, then it scrolls. */}
                    <div className="ag-scroll-quiet flex max-h-56 flex-col overflow-y-auto">
                        {projects.map((entry) => (
                            <EntryRow key={entry.key} entry={entry} close={close} />
                        ))}
                    </div>
                </div>
            </PopoverContent>
        </Popover>
    )
}
