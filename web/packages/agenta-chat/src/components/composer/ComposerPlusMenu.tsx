import {
    Fragment,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent,
    type ReactNode,
    type RefObject,
} from "react"

import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {modifierKeyLabel} from "@agenta/shared/utils"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Kbd,
    MenuGlide,
    MenuSheet,
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@agenta/ui/ui"
import {At, Command, Folder, Plus, UploadSimple} from "@phosphor-icons/react"

import {returnFocusTo} from "./ComposerPopover"

/** Arrow keys, Home and End move between the sheet's enabled rows, as in the desktop menu. */
function moveRowFocus(event: ReactKeyboardEvent<HTMLDivElement>) {
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"]
    if (!keys.includes(event.key)) return
    const rows = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
    )
    if (rows.length === 0) return
    event.preventDefault()
    const at = rows.indexOf(document.activeElement as HTMLButtonElement)
    const next =
        event.key === "Home"
            ? 0
            : event.key === "End"
              ? rows.length - 1
              : (at + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length
    rows[at === -1 && event.key === "ArrowUp" ? rows.length - 1 : next]?.focus()
}

export interface ComposerPlusActions {
    /** Upload files / Add a folder; omitted when attachments are off. */
    onUploadFiles?: () => void
    onAddFolder?: () => void
    /** Mention a file: types `@` into the field. */
    onMention?: () => void
    /** Commands and skills: types `/` into the field. */
    onCommands?: () => void
    /** Uploads are not possible right now (the reason shows as the row's line). */
    uploadBlockedReason?: string | null
}

interface Row {
    key: string
    icon: ReactNode
    label: string
    description: string
    keys?: string
    disabled?: boolean
    onSelect: () => void
    /** It types into the field, so it runs once the menu has closed and let go of focus. */
    afterClose?: boolean
}

/** The `+` in the bar: add files or a folder, mention a file, or open the commands. */
// Stable, so it runs on open only; after Radix's own open focus, which would take it back.
const focusFirstRow = (content: HTMLDivElement | null) => {
    requestAnimationFrame(() =>
        content?.querySelector<HTMLElement>("[role=menuitem]:not([data-disabled])")?.focus(),
    )
}

export function ComposerPlusMenu({
    actions,
    anchorRef,
    compact,
    touch,
    keyHints,
    disabled,
    onOpenChange,
}: {
    actions: ComposerPlusActions
    anchorRef: RefObject<HTMLElement | null>
    compact: boolean
    touch: boolean
    /** Key tooltips and row keys: a pointer and room for them. */
    keyHints: boolean
    disabled?: boolean
    onOpenChange?: (open: boolean) => void
}) {
    const t = useT(chatChatComposerCatalog)
    const [open, setOpenState] = useState(false)
    const setOpen = (next: boolean) => {
        setOpenState(next)
        onOpenChange?.(next)
    }
    // The sheet's highlighted row; the dropdown's is Radix's focus.
    const [activeKey, setActiveKey] = useState<string | null>(null)
    const triggerRef = useRef<HTMLButtonElement>(null)
    // A picked row put focus where it acts (the field, a file dialog); closing must not take it back.
    const pickedRef = useRef(false)
    // A row that types `@` or `/`: run while the menu still holds focus, its list would close at once.
    const pendingRef = useRef<(() => void) | null>(null)
    const pickRow = (row: Row) => {
        pickedRef.current = true
        if (row.afterClose) pendingRef.current = row.onSelect
        else row.onSelect()
    }
    const returnFocus = (event: Event) => {
        event.preventDefault()
        const pending = pendingRef.current
        pendingRef.current = null
        if (pending) pending()
        else if (!pickedRef.current) returnFocusTo(triggerRef.current)
        pickedRef.current = false
    }
    // The menu spans the composer and sits 6px above it: offsets from the `+` to the shell's edges.
    const [place, setPlace] = useState({sideOffset: 6, alignOffset: 0, width: 0})

    const files: Row[] = []
    if (actions.onUploadFiles)
        files.push({
            key: "upload",
            icon: <UploadSimple size={14} />,
            label: t("chat.chatComposer.uploadFiles"),
            description: actions.uploadBlockedReason ?? t("chat.chatComposer.uploadFilesHint"),
            keys: modifierKeyLabel() === "⌘" ? "⌘U" : "Ctrl+U",
            disabled: !!actions.uploadBlockedReason,
            onSelect: actions.onUploadFiles,
        })
    if (actions.onAddFolder)
        files.push({
            key: "folder",
            icon: <Folder size={14} />,
            label: t("chat.chatComposer.addFolder"),
            description: actions.uploadBlockedReason ?? t("chat.chatComposer.addFolderHint"),
            disabled: !!actions.uploadBlockedReason,
            onSelect: actions.onAddFolder,
        })
    const field: Row[] = []
    if (actions.onMention)
        field.push({
            key: "mention",
            icon: <At size={14} />,
            label: t("chat.chatComposer.mentionFile"),
            description: t("chat.chatComposer.mentionFileHint"),
            keys: "@",
            onSelect: actions.onMention,
            afterClose: true,
        })
    if (actions.onCommands)
        field.push({
            key: "commands",
            icon: <Command size={14} />,
            label: t("chat.chatComposer.commandsSkills"),
            description: t("chat.chatComposer.commandsSkillsHint"),
            keys: "/",
            onSelect: actions.onCommands,
            afterClose: true,
        })
    const groups = [files, field].filter((group) => group.length > 0)

    if (groups.length === 0) return null

    const rowBody = (row: Row) => (
        <>
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-secondary text-muted-foreground">
                {row.icon}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-label font-medium text-foreground">{row.label}</span>
                <span className="truncate text-meta text-muted-foreground">{row.description}</span>
            </span>
            {/* An off row names no key (uploads-off). */}
            {row.keys && keyHints && !row.disabled ? <Kbd>{row.keys}</Kbd> : null}
        </>
    )
    const rowClass =
        "ag-menu-row relative flex min-h-9 w-full cursor-pointer select-none items-center gap-2.5 rounded-sm px-2 py-1.5 text-left outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50"

    const firstEnabled = groups.flat().find((row) => !row.disabled)?.key ?? null
    const trigger = (
        <Button
            ref={triggerRef}
            variant="ghost"
            size="icon-sm"
            disabled={disabled}
            aria-label={t("chat.chatComposer.add")}
            data-state={open ? "open" : "closed"}
            {...(compact
                ? {
                      "aria-haspopup": "menu" as const,
                      "aria-expanded": open,
                      onClick: () => {
                          setActiveKey(firstEnabled)
                          setOpen(true)
                      },
                  }
                : {})}
            className="rounded-md text-muted-foreground [&>svg]:transition-transform [&>svg]:duration-base [&>svg]:ease-out data-[state=open]:[&>svg]:rotate-45 motion-reduce:[&>svg]:transition-none"
        >
            <Plus className="size-4" />
        </Button>
    )

    if (compact) {
        const pick = (row: Row) => {
            setOpen(false)
            pickRow(row)
        }
        return (
            <>
                {trigger}
                <MenuSheet
                    open={open}
                    onOpenChange={setOpen}
                    title={t("chat.chatComposer.add")}
                    onCloseAutoFocus={returnFocus}
                >
                    <div
                        role="menu"
                        aria-label={t("chat.chatComposer.add")}
                        className="relative flex flex-col gap-1 p-1"
                        onKeyDown={moveRowFocus}
                    >
                        <MenuGlide />
                        {groups.map((group, index) => (
                            <Fragment key={group[0].key}>
                                {index > 0 ? (
                                    <div
                                        role="separator"
                                        className="-mx-1 my-1 h-px bg-border-muted"
                                    />
                                ) : null}
                                {group.map((row) => (
                                    <button
                                        key={row.key}
                                        type="button"
                                        role="menuitem"
                                        disabled={row.disabled}
                                        data-disabled={row.disabled || undefined}
                                        data-glide-active={activeKey === row.key || undefined}
                                        onFocus={() => setActiveKey(row.key)}
                                        onPointerMove={() => !row.disabled && setActiveKey(row.key)}
                                        onClick={() => pick(row)}
                                        className={`${rowClass} border-0 bg-transparent`}
                                    >
                                        {rowBody(row)}
                                    </button>
                                ))}
                            </Fragment>
                        ))}
                    </div>
                </MenuSheet>
            </>
        )
    }

    const menuTrigger = <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>

    return (
        <TooltipProvider delayDuration={400}>
            <DropdownMenu
                // Not modal: a click on the field closes the menu and lands in the field.
                modal={false}
                open={open}
                onOpenChange={(next) => {
                    const shell = anchorRef.current?.getBoundingClientRect()
                    const button = triggerRef.current?.getBoundingClientRect()
                    if (next && shell && button) {
                        setPlace({
                            sideOffset: button.top - shell.top + 6,
                            alignOffset: shell.left - button.left,
                            width: shell.width,
                        })
                    }
                    setOpen(next)
                }}
            >
                {keyHints ? (
                    <Tooltip>
                        <TooltipTrigger asChild>{menuTrigger}</TooltipTrigger>
                        <TooltipContent>{t("chat.chatComposer.add")}</TooltipContent>
                    </Tooltip>
                ) : (
                    menuTrigger
                )}
                <DropdownMenuContent
                    ref={focusFirstRow}
                    side="top"
                    align="start"
                    sideOffset={place.sideOffset}
                    alignOffset={place.alignOffset}
                    style={{width: place.width || undefined}}
                    onCloseAutoFocus={returnFocus}
                    className="max-h-none"
                >
                    {groups.map((group, index) => (
                        <Fragment key={group[0].key}>
                            {index > 0 ? (
                                <DropdownMenuSeparator className="bg-border-muted" />
                            ) : null}
                            {group.map((row) => (
                                <DropdownMenuItem
                                    key={row.key}
                                    disabled={row.disabled}
                                    onSelect={() => pickRow(row)}
                                    // The pointer leaving keeps the row active, so the fill, ↑ ↓ and ↵ agree.
                                    onPointerLeave={(event) => event.preventDefault()}
                                    className={rowClass}
                                >
                                    {rowBody(row)}
                                </DropdownMenuItem>
                            ))}
                        </Fragment>
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>
        </TooltipProvider>
    )
}
