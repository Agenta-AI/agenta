import {useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import searchCatalog from "@agenta/i18n/catalogs/shell.search"
import type {SidebarFailure} from "@agenta/navigation/sidebar"
import {useIsPhone} from "@agenta/ui/phone"
import {
    cn,
    Command,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
    CommandShortcut,
    Dialog,
    DialogContent,
    DialogTitle,
    Kbd,
    SkeletonBlock,
} from "@agenta/ui/ui"
import {ArrowElbowDownLeftIcon} from "@phosphor-icons/react"

import {BottomSheet} from "./BottomSheet"
import {FailureLine} from "./ListLines"
import {useMoreBelow} from "./useMoreBelow"

/** One row: a place to go, or a thing to do. */
export interface SearchEntry {
    key: string
    label: string
    icon: ReactNode
    /** Quiet text after the name: a session's agent. */
    note?: string
    /** At the end of the row: a session's state and day. */
    end?: ReactNode
    /** Extra work of a pick, before the link is followed. */
    onSelect?: () => void
    href?: string
}

export interface SearchGroup {
    key: string
    heading: string
    entries: SearchEntry[]
}

/** The one state the results are in. */
export type SearchResults =
    | {kind: "loading"}
    | ({kind: "failed"} & SidebarFailure)
    /** `next` is one step further, picked with Enter. */
    | {kind: "none"; text: string; next?: SearchEntry}
    /** `failure`: a part of the rows did not load. */
    | {kind: "ready"; groups: SearchGroup[]; failure?: SidebarFailure}

export interface SearchWindowProps {
    title: string
    placeholder: string
    text: string
    onTextChange: (text: string) => void
    results: SearchResults
    /** The next results are on their way; the last ones stay. */
    busy: boolean
    /** At the end of the key hints. */
    hint: {keys: readonly string[]; label: string} | null
    onClose: () => void
    /** Follows an entry's `href`; the host owns its router. */
    onNavigate: (href: string) => void
}

// 1ms, not "none": Radix waits for the end of the animation. Used many times an hour (MICRO-04).
const INSTANT =
    "data-[state=open]:![animation-duration:1ms] data-[state=closed]:![animation-duration:1ms]"
const BARS = ["w-[46%]", "w-[62%]", "w-[38%]", "w-[54%]"]
const ROW = "min-h-9 rounded-md py-0 text-body-sm in-[.ag-sb-sheet]:min-h-11"

/** The name, with the letters that match in semibold. */
const Matched = ({label, text}: {label: string; text: string}) => {
    const at = text ? label.toLowerCase().indexOf(text.toLowerCase()) : -1
    if (at < 0) return label
    return (
        <>
            {label.slice(0, at)}
            <b className="font-semibold">{label.slice(at, at + text.length)}</b>
            {label.slice(at + text.length)}
        </>
    )
}

const LoadingEntries = () => {
    const t = useT(searchCatalog)
    return (
        <div role="status" aria-label={t("shell.search.searching")} className="ag-sb-wait">
            {BARS.map((width) => (
                <div key={width} className={cn("mt-0.5 flex items-center gap-2 px-2", ROW)}>
                    <SkeletonBlock active className="size-4 shrink-0 rounded-sm" />
                    <SkeletonBlock active className={cn("h-3 rounded-xs", width)} />
                </div>
            ))}
        </div>
    )
}

/** What the keys do. A phone has none. */
const KeyHints = ({results, hint}: Pick<SearchWindowProps, "results" | "hint">) => {
    const t = useT(searchCatalog)
    const rows = results.kind === "ready"
    return (
        <div className="flex h-9 items-center gap-4 border-0 border-t border-solid border-border-muted px-4 text-meta text-muted-foreground">
            {rows ? (
                <span className="flex items-center gap-1">
                    <Kbd>↑</Kbd>
                    <Kbd>↓</Kbd>
                    {t("shell.search.move")}
                </span>
            ) : null}
            {rows || (results.kind === "none" && results.next) ? (
                <span className="flex items-center gap-1">
                    <Kbd>
                        <ArrowElbowDownLeftIcon className="size-2.5" />
                    </Kbd>
                    {t("shell.search.open")}
                </span>
            ) : null}
            {hint ? (
                <span className="ml-auto flex items-center gap-1">
                    {hint.keys.map((key) => (
                        <Kbd key={key}>{key}</Kbd>
                    ))}
                    {hint.label}
                </span>
            ) : null}
        </div>
    )
}

const SearchBody = ({
    title,
    placeholder,
    text,
    onTextChange,
    results,
    busy,
    hint,
    onClose,
    onNavigate,
    phone,
}: SearchWindowProps & {phone: boolean}) => {
    const list = useRef<HTMLDivElement>(null)
    useMoreBelow(list)

    const word = text.trim()
    const groups = results.kind === "ready" ? results.groups.filter((g) => g.entries.length) : []
    const next = results.kind === "none" ? results.next : undefined
    const values = [
        ...groups.flatMap((group) => group.entries.map((entry) => `${group.key}:${entry.key}`)),
        ...(next ? [next.key] : []),
    ]
    // The first row is marked until the person moves; rows that come later do not leave it behind.
    const [moved, setMoved] = useState<string | null>(null)
    const marked = moved !== null && values.includes(moved) ? moved : (values[0] ?? "")

    const pick = (entry: SearchEntry) => {
        // A step further stays in the window.
        if (entry !== next) onClose()
        entry.onSelect?.()
        if (entry.href) onNavigate(entry.href)
    }
    const row = (entry: SearchEntry, value: string) => (
        <CommandItem key={value} value={value} className={ROW} onSelect={() => pick(entry)}>
            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground group-data-[selected=true]/command-item:text-foreground">
                {entry.icon}
            </span>
            <span className="min-w-0 truncate">
                {entry === next ? entry.label : <Matched label={entry.label} text={word} />}
            </span>
            {entry.note ? (
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{entry.note}</span>
            ) : null}
            {entry.end ? (
                <CommandShortcut className="flex shrink-0 items-center gap-2 text-meta tracking-normal group-data-[selected=true]/command-item:text-muted-foreground">
                    {entry.end}
                </CommandShortcut>
            ) : null}
        </CommandItem>
    )

    return (
        <Command
            label={title}
            shouldFilter={false}
            value={marked}
            onValueChange={(value) => setMoved(value === values[0] ? null : value)}
            className="ag-sb-find p-0"
        >
            <CommandInput
                look={phone ? "field" : "window"}
                value={text}
                onValueChange={(value) => {
                    setMoved(null)
                    onTextChange(value)
                }}
                placeholder={placeholder}
                loading={busy}
                autoFocus
            />
            <CommandList
                ref={list}
                glide={false}
                className="ag-sb-more max-h-80 overscroll-contain px-2 pb-2 pt-1 in-[.ag-sb-sheet]:max-h-[calc(70dvh-108px)] in-[.ag-sb-sheet]:px-0"
            >
                {results.kind === "loading" ? <LoadingEntries /> : null}
                {results.kind === "failed" ? (
                    <FailureLine {...results} className="mt-1 min-h-8 px-2" />
                ) : null}
                {results.kind === "none" ? (
                    <>
                        <p
                            role="status"
                            className="ag-sb-note m-0 mt-1 flex min-h-8 items-center px-2 text-body-sm text-muted-foreground"
                        >
                            {results.text}
                        </p>
                        {next ? row(next, next.key) : null}
                    </>
                ) : null}
                {results.kind === "ready" && results.failure ? (
                    <FailureLine {...results.failure} className="mt-1 min-h-8 px-2" />
                ) : null}
                {groups.map((group) => (
                    <CommandGroup
                        key={group.key}
                        heading={group.heading}
                        className="p-0 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2"
                    >
                        {group.entries.map((entry) => row(entry, `${group.key}:${entry.key}`))}
                    </CommandGroup>
                ))}
            </CommandList>
            {phone ? null : <KeyHints results={results} hint={hint} />}
        </Command>
    )
}

/**
 * The search window: a field over its results, at once, in the same place each time. The host does
 * the matching, some of it on the server.
 */
export const SearchWindow = (props: SearchWindowProps) => {
    const {title, onClose} = props
    const phone = useIsPhone()
    const onOpenChange = (open: boolean) => (open ? undefined : onClose())
    if (phone)
        return (
            <BottomSheet open onOpenChange={onOpenChange} title={title}>
                <div data-part-size="phone">
                    <SearchBody {...props} phone />
                </div>
            </BottomSheet>
        )
    return (
        <Dialog open onOpenChange={onOpenChange}>
            <DialogContent
                showCloseButton={false}
                aria-describedby={undefined}
                overlayClassName={INSTANT}
                // Hung from the top, so the field stays in place while the list changes. The
                // window's own margin is 16px.
                className={cn(
                    "mt-[calc(14dvh-16px)] w-120 gap-0 self-start overflow-hidden rounded-xl border-0 p-0",
                    INSTANT,
                )}
            >
                <DialogTitle className="sr-only">{title}</DialogTitle>
                <SearchBody {...props} phone={false} />
            </DialogContent>
        </Dialog>
    )
}
