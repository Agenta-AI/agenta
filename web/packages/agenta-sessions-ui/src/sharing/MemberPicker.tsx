import {
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent,
    type ReactNode,
} from "react"

import type {ProjectMemberProfile} from "@agenta/entities/sharing"
import {Banner} from "@agenta/ui/composed"
import {
    Button,
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
    GlideList,
    Popover,
    PopoverAnchor,
    PopoverContent,
    SkeletonBlock,
    cn,
} from "@agenta/ui/ui"
import {MagnifyingGlassIcon, UsersThreeIcon, XIcon} from "@phosphor-icons/react"

import {memberPickerCopy} from "./copy"
import {PersonAvatar, personName, type SharingPerson} from "./people"

export interface MemberPickerProps {
    /** "multiple": chips for several people; "single": one person (the transfer picker). */
    mode?: "multiple" | "single"
    /** Project members for the current search (the members route, never workspace members). */
    members: readonly ProjectMemberProfile[]
    search: string
    onSearch: (text: string) => void
    /** The picked people, shown as chips. */
    selected: readonly SharingPerson[]
    onPick: (member: ProjectMemberProfile) => void
    onRemove: (userId: string) => void
    /** Never listed (the owner). */
    excludeUserIds?: readonly string[]
    /** Listed with "Has access" and not pickable. */
    accessUserIds?: readonly string[]
    /** People the server refused (a 422 `invalid_grantee`): the field gets the error border. */
    invalidUserIds?: readonly string[]
    loading?: boolean
    error?: boolean
    onRetry?: () => void
    /** The list loads again after an error. */
    retrying?: boolean
    /** Opens the project's members page; the empty list offers it. */
    onAddMembers?: () => void
    /** A control at the field's end (the invite role), inside its border. */
    end?: ReactNode
    /** The empty field's text, in place of "Add people by name or email". */
    placeholder?: string
    disabled?: boolean
    className?: string
}

export const MemberPicker = ({
    mode = "multiple",
    members,
    search,
    onSearch,
    selected,
    onPick,
    onRemove,
    excludeUserIds = [],
    accessUserIds = [],
    invalidUserIds = [],
    loading = false,
    error = false,
    onRetry,
    retrying = false,
    onAddMembers,
    end,
    placeholder = memberPickerCopy.placeholder,
    disabled = false,
    className,
}: MemberPickerProps) => {
    const listId = useId()
    const fieldRef = useRef<HTMLDivElement | null>(null)
    const inputRef = useRef<HTMLInputElement | null>(null)
    const listRef = useRef<HTMLDivElement | null>(null)
    const [open, setOpen] = useState(false)
    // Closed for real: else it would open by itself once it is on again.
    if (open && disabled) setOpen(false)
    const [active, setActive] = useState(0)

    const selectedIds = useMemo(() => new Set(selected.map((p) => p.user_id)), [selected])
    const options = useMemo(
        () =>
            members.filter(
                (member) =>
                    !excludeUserIds.includes(member.user_id) && !selectedIds.has(member.user_id),
            ),
        [members, excludeUserIds, selectedIds],
    )
    const pickable = (member: ProjectMemberProfile) => !accessUserIds.includes(member.user_id)
    const showInput = mode === "multiple" || selected.length === 0

    const pick = (member: ProjectMemberProfile) => {
        if (!pickable(member)) return
        onPick(member)
        onSearch("")
        setActive(0)
        if (mode === "single") setOpen(false)
        inputRef.current?.focus()
    }

    /** Moves the highlight by keyboard, and scrolls the list to it. */
    const moveTo = (index: number) => {
        setActive(index)
        listRef.current
            ?.querySelectorAll("[role=option]")
            [index]?.scrollIntoView({block: "nearest"})
    }

    // The search and the chip of a single pick take each other's place: the focus moves along.
    const hadInput = useRef(showInput)
    useEffect(() => {
        if (hadInput.current === showInput) return
        hadInput.current = showInput
        if (document.activeElement !== document.body) return
        const next = showInput ? inputRef.current : fieldRef.current?.querySelector("button")
        next?.focus({preventScroll: true})
    }, [showInput])

    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "ArrowDown") {
            event.preventDefault()
            setOpen(true)
            // The first press opens the list on its first member.
            moveTo(open ? Math.min(active + 1, Math.max(options.length - 1, 0)) : 0)
        } else if (event.key === "ArrowUp") {
            event.preventDefault()
            moveTo(Math.max(active - 1, 0))
        } else if (event.key === "Enter") {
            const member = options[active]
            if (open && member) {
                event.preventDefault()
                pick(member)
            }
        } else if (event.key === "Backspace" && !search && selected.length > 0) {
            onRemove(selected[selected.length - 1].user_id)
        } else if (event.key === "Escape" && open) {
            event.stopPropagation()
            setOpen(false)
        }
    }

    const query = search.trim()

    const noMembers = !loading && !error && options.length === 0 && !query
    const noMatch = !loading && !error && options.length === 0 && Boolean(query)

    return (
        <Popover open={open} onOpenChange={setOpen} modal={false}>
            <PopoverAnchor asChild>
                <div
                    ref={fieldRef}
                    className={cn(
                        "focus-ring-field box-border flex min-h-8 in-data-[part-size=phone]:min-h-11 flex-1 flex-wrap items-center gap-1 rounded-control border border-solid border-border bg-background px-0.75 py-0.75",
                        invalidUserIds.some((id) => selectedIds.has(id)) && "border-error",
                        disabled && "opacity-50",
                        className,
                    )}
                    onClick={() => inputRef.current?.focus()}
                >
                    {showInput && selected.length === 0 ? (
                        <MagnifyingGlassIcon
                            className="ml-1.5 mr-1 size-4 shrink-0 text-foreground"
                            aria-hidden
                        />
                    ) : null}
                    {selected.map((person) => {
                        const invalid = invalidUserIds.includes(person.user_id)
                        return (
                            <span
                                key={person.user_id}
                                data-invalid={invalid || undefined}
                                className="inline-flex h-6 items-center gap-1.5 rounded-control bg-selected px-2 text-meta font-medium"
                            >
                                <PersonAvatar person={person} size={16} />
                                {personName(person)}
                                <button
                                    type="button"
                                    aria-label={memberPickerCopy.remove(personName(person))}
                                    disabled={disabled}
                                    onClick={(event) => {
                                        event.stopPropagation()
                                        onRemove(person.user_id)
                                    }}
                                    className="relative flex cursor-pointer items-center border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground in-data-[part-size=phone]:after:absolute in-data-[part-size=phone]:after:-inset-3.5 in-data-[part-size=phone]:after:content-['']"
                                >
                                    <XIcon size={12} aria-hidden />
                                </button>
                            </span>
                        )
                    })}
                    {showInput ? (
                        <input
                            ref={inputRef}
                            type="text"
                            role="combobox"
                            aria-expanded={open}
                            aria-controls={listId}
                            aria-autocomplete="list"
                            disabled={disabled}
                            value={search}
                            placeholder={selected.length === 0 ? placeholder : ""}
                            onChange={(event) => {
                                onSearch(event.target.value)
                                setActive(0)
                                setOpen(true)
                            }}
                            // A focus alone (the dialog focuses this input when it opens) does
                            // not open the list: it would cover the dialog's footer (QA D9).
                            // A click, typing or the arrow key opens it.
                            onClick={() => setOpen(true)}
                            onKeyDown={onKeyDown}
                            className="min-w-20 flex-1 border-0 bg-transparent px-1 py-0 text-field-md text-foreground in-data-[part-size=phone]:text-field-lg outline-none [font-family:inherit] placeholder:text-muted-foreground"
                        />
                    ) : null}
                    {end ? (
                        // Its own clicks stay its own: they must not focus the search.
                        <span
                            className="ml-auto flex shrink-0"
                            onClick={(e) => e.stopPropagation()}
                        >
                            {end}
                        </span>
                    ) : null}
                </div>
            </PopoverAnchor>
            <PopoverContent
                align="start"
                className="flex max-h-[min(20rem,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] flex-col gap-0.5 p-1"
                onOpenAutoFocus={(event) => event.preventDefault()}
                onInteractOutside={(event) => {
                    if (fieldRef.current?.contains(event.target as Node)) event.preventDefault()
                }}
            >
                {noMembers || noMatch || error ? null : (
                    <span className="px-1.5 pb-1 pt-1 text-meta font-medium text-muted-foreground">
                        {memberPickerCopy.heading()}
                    </span>
                )}
                <GlideList
                    ref={listRef}
                    id={listId}
                    role="listbox"
                    aria-label={memberPickerCopy.heading()}
                    className="min-h-0 overflow-y-auto overscroll-contain"
                >
                    {loading ? (
                        <div aria-busy>
                            {["w-40", "w-28", "w-32"].map((width) => (
                                <div key={width} className="flex h-8 items-center gap-2 px-2">
                                    <SkeletonBlock shape="mark" className="size-4 shrink-0" />
                                    <SkeletonBlock className={cn("h-3", width)} />
                                </div>
                            ))}
                        </div>
                    ) : error ? (
                        <div className="p-1">
                            <Banner
                                tone="destructive"
                                actions={
                                    onRetry
                                        ? [
                                              {
                                                  label: memberPickerCopy.retry,
                                                  busy: retrying,
                                                  onSelect: onRetry,
                                              },
                                          ]
                                        : undefined
                                }
                            >
                                {memberPickerCopy.error}
                            </Banner>
                        </div>
                    ) : noMatch ? (
                        <div role="status" className="flex flex-col gap-1 px-2.5 py-4 text-center">
                            <span className="text-body font-medium">
                                {memberPickerCopy.noMatch(query)}
                            </span>
                            <span className="text-body-sm text-muted-foreground">
                                {memberPickerCopy.noMatchHint}
                            </span>
                        </div>
                    ) : noMembers ? (
                        <Empty className="gap-3 p-4">
                            <EmptyHeader>
                                <EmptyMedia variant="icon">
                                    <UsersThreeIcon />
                                </EmptyMedia>
                                <EmptyTitle className="text-label font-normal">
                                    {memberPickerCopy.noMembersTitle}
                                </EmptyTitle>
                                <EmptyDescription className="text-label">
                                    {memberPickerCopy.noMembersDescription}
                                </EmptyDescription>
                            </EmptyHeader>
                            {onAddMembers ? (
                                <EmptyContent>
                                    <Button variant="outline" size="sm" onClick={onAddMembers}>
                                        {memberPickerCopy.addMembers}
                                    </Button>
                                </EmptyContent>
                            ) : null}
                        </Empty>
                    ) : (
                        options.map((member, index) => {
                            const enabled = pickable(member)
                            return (
                                <div
                                    key={member.user_id}
                                    role="option"
                                    aria-selected={index === active}
                                    aria-disabled={!enabled || undefined}
                                    data-glide-active={(enabled && index === active) || undefined}
                                    onMouseDown={(event) => event.preventDefault()}
                                    onMouseEnter={() => setActive(index)}
                                    onClick={() => pick(member)}
                                    className={cn(
                                        "ag-menu-row relative flex items-center gap-2 rounded-sm px-2 py-1.5",
                                        enabled ? "cursor-pointer" : "cursor-default opacity-60",
                                    )}
                                >
                                    <PersonAvatar person={member} size={16} />
                                    <span className="min-w-0 flex-1 truncate text-label font-medium">
                                        {personName(member)}
                                    </span>
                                    {enabled ? (
                                        member.name ? (
                                            <span className="min-w-0 max-w-1/2 truncate text-meta font-medium leading-4.5 text-muted-foreground">
                                                {member.email}
                                            </span>
                                        ) : null
                                    ) : (
                                        <span className="text-meta text-muted-foreground">
                                            {memberPickerCopy.hasAccess}
                                        </span>
                                    )}
                                </div>
                            )
                        })
                    )}
                </GlideList>
                {/* The transfer picker adds nobody, and the empty state says who can be added. */}
                {noMembers || mode === "single" ? null : (
                    <>
                        <div className="my-1 h-px bg-border" />
                        <span className="px-2.5 pb-1.5 pt-1 text-meta text-muted-foreground">
                            {memberPickerCopy.footer}
                        </span>
                    </>
                )}
            </PopoverContent>
        </Popover>
    )
}
