import {
    Fragment,
    useLayoutEffect,
    useRef,
    useState,
    type ComponentProps,
    type ReactNode,
    type RefObject,
} from "react"

import {PHONE_ROW, PHONE_ROW_ICON, TWO_LINE_LIFT} from "@agenta/editor/palette"
import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {modifierKeyLabel} from "@agenta/shared/utils"
import {UploadSimpleIcon as UploadSimple} from "@agenta/ui/icons"
import {cn} from "@agenta/ui/styles"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Kbd,
} from "@agenta/ui/ui"
import {At, Command, Folder, Plus} from "@phosphor-icons/react"

import {returnFocusTo} from "./ComposerPopover"
import {ComposerTip} from "./ComposerTip"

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

export interface PlusRow {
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

export interface PlusRowGroup {
    key: "files" | "field"
    rows: PlusRow[]
}

/** A row of the `+` menu and of the phone's sheet. */
export const PLUS_ROW = cn(
    "ag-menu-row relative flex min-h-9 w-full cursor-pointer select-none items-center gap-2.5 rounded-sm px-2 py-1.5 text-left outline-none data-[disabled]:cursor-default data-[disabled]:opacity-50",
    PHONE_ROW,
)

/** The rows that this host offers: files, then what types into the field. */
export function usePlusRows(actions: ComposerPlusActions): PlusRowGroup[] {
    const t = useT(chatChatComposerCatalog)
    const files: PlusRow[] = []
    if (actions.onUploadFiles)
        files.push({
            key: "upload",
            icon: <UploadSimple />,
            label: t("chat.chatComposer.uploadFiles"),
            description: actions.uploadBlockedReason ?? t("chat.chatComposer.uploadFilesHint"),
            keys: modifierKeyLabel() === "⌘" ? "⌘U" : "Ctrl+U",
            disabled: !!actions.uploadBlockedReason,
            onSelect: actions.onUploadFiles,
        })
    if (actions.onAddFolder)
        files.push({
            key: "folder",
            icon: <Folder />,
            label: t("chat.chatComposer.addFolder"),
            description: actions.uploadBlockedReason ?? t("chat.chatComposer.addFolderHint"),
            disabled: !!actions.uploadBlockedReason,
            onSelect: actions.onAddFolder,
        })
    const field: PlusRow[] = []
    if (actions.onMention)
        field.push({
            key: "mention",
            icon: <At />,
            label: t("chat.chatComposer.mentionFile"),
            description: t("chat.chatComposer.mentionFileHint"),
            keys: "@",
            onSelect: actions.onMention,
            afterClose: true,
        })
    if (actions.onCommands)
        field.push({
            key: "commands",
            icon: <Command />,
            label: t("chat.chatComposer.commandsSkills"),
            description: t("chat.chatComposer.commandsSkillsHint"),
            keys: "/",
            onSelect: actions.onCommands,
            afterClose: true,
        })
    const groups: PlusRowGroup[] = [
        {key: "files", rows: files},
        {key: "field", rows: field},
    ]
    return groups.filter((group) => group.rows.length > 0)
}

/** Runs a picked row and says where the focus goes once the menu has closed. */
export function usePlusFocus(triggerRef: RefObject<HTMLButtonElement | null>) {
    // A picked row put focus where it acts (the field, a file dialog); closing must not take it back.
    const pickedRef = useRef(false)
    // A row that types `@` or `/`: run while the menu still holds focus, its list would close at once.
    const pendingRef = useRef<(() => void) | null>(null)
    return {
        pickRow: (row: PlusRow) => {
            pickedRef.current = true
            if (row.afterClose) pendingRef.current = row.onSelect
            else row.onSelect()
        },
        returnFocus: (event: Event) => {
            event.preventDefault()
            const pending = pendingRef.current
            pendingRef.current = null
            if (pending) pending()
            else if (!pickedRef.current) returnFocusTo(triggerRef.current)
            pickedRef.current = false
        },
    }
}

export function PlusRowBody({row, keyHints = false}: {row: PlusRow; keyHints?: boolean}) {
    return (
        <>
            <span
                className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-md bg-secondary text-muted-foreground [&_svg]:size-3.5",
                    PHONE_ROW_ICON,
                )}
            >
                {row.icon}
            </span>
            <span className={cn("flex min-w-0 flex-1 flex-col", TWO_LINE_LIFT)}>
                <span className="truncate text-label font-medium text-foreground">{row.label}</span>
                <span className="truncate text-meta text-muted-foreground">{row.description}</span>
            </span>
            {/* An off row names no key (uploads-off). */}
            {row.keys && keyHints && !row.disabled ? <Kbd>{row.keys}</Kbd> : null}
        </>
    )
}

/** The `+` in the bar; it turns into an × while its menu is open. */
export function PlusButton({open, ...props}: {open: boolean} & ComponentProps<typeof Button>) {
    const t = useT(chatChatComposerCatalog)
    return (
        <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("chat.chatComposer.add")}
            {...props}
            // After the props: a tooltip around it sets its own state there.
            data-state={open ? "open" : "closed"}
            className="rounded-md text-muted-foreground [&>svg]:transition-transform [&>svg]:duration-base [&>svg]:ease-out data-[state=open]:[&>svg]:rotate-45 motion-reduce:[&>svg]:transition-none"
        >
            <Plus className="size-4" />
        </Button>
    )
}

// Stable, so it runs on open only; after Radix's own open focus, which would take it back.
const focusFirstRow = (content: HTMLDivElement | null) => {
    requestAnimationFrame(() =>
        content?.querySelector<HTMLElement>("[role=menuitem]:not([data-disabled])")?.focus(),
    )
}

/** The `+` in the bar: add files or a folder, mention a file, or open the commands. */
export function ComposerPlusMenu({
    actions,
    anchorRef,
    keyHints,
    disabled,
    open,
    onOpenChange,
}: {
    actions: ComposerPlusActions
    anchorRef: RefObject<HTMLElement | null>
    /** Key tooltips and row keys: a pointer and room for them. */
    keyHints: boolean
    disabled?: boolean
    open: boolean
    onOpenChange: (open: boolean) => void
}) {
    const t = useT(chatChatComposerCatalog)
    const groups = usePlusRows(actions)
    const triggerRef = useRef<HTMLButtonElement>(null)
    const {pickRow, returnFocus} = usePlusFocus(triggerRef)
    // The menu spans the composer and sits 6px above it: offsets from the `+` to the shell's edges.
    const [place, setPlace] = useState({sideOffset: 6, alignOffset: 0, width: 0})
    // It can also open by a resize, when the phone's sheet was open at 768px.
    useLayoutEffect(() => {
        if (!open) return
        const measure = () => {
            const shell = anchorRef.current?.getBoundingClientRect()
            const button = triggerRef.current?.getBoundingClientRect()
            if (!shell || !button) return
            setPlace({
                sideOffset: button.top - shell.top + 6,
                alignOffset: shell.left - button.left,
                width: shell.width,
            })
        }
        measure()
        window.addEventListener("resize", measure)
        return () => window.removeEventListener("resize", measure)
    }, [open, anchorRef])

    if (groups.length === 0) return null

    const menuTrigger = (
        <DropdownMenuTrigger asChild>
            <PlusButton ref={triggerRef} open={open} disabled={disabled} />
        </DropdownMenuTrigger>
    )

    return (
        <DropdownMenu
            // Not modal: a click on the field closes the menu and lands in the field.
            modal={false}
            open={open}
            onOpenChange={onOpenChange}
        >
            {keyHints ? (
                <ComposerTip title={t("chat.chatComposer.add")} align="start">
                    {menuTrigger}
                </ComposerTip>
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
                    <Fragment key={group.key}>
                        {index > 0 ? (
                            <DropdownMenuSeparator className="my-1.5 bg-border-muted" />
                        ) : null}
                        {group.rows.map((row) => (
                            <DropdownMenuItem
                                key={row.key}
                                disabled={row.disabled}
                                onSelect={() => pickRow(row)}
                                // The pointer leaving keeps the row active, so the fill, ↑ ↓ and ↵ agree.
                                onPointerLeave={(event) => event.preventDefault()}
                                // The kit sets its own padding for a one-line row.
                                className={cn(PLUS_ROW, "py-1.5!")}
                            >
                                <PlusRowBody row={row} keyHints={keyHints} />
                            </DropdownMenuItem>
                        ))}
                    </Fragment>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}
