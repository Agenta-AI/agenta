/** The trigger lists over the composer (`/` and `@`): one plugin, so only one claims Enter. */
import {
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react"

import {useT} from "@agenta/i18n"
import uiChatInputCatalog from "@agenta/i18n/catalogs/ui.chatInput"
import {CaretLeftIcon as CaretLeft} from "@agenta/ui/icons"
import {LIFT} from "@agenta/ui/styles"
import {cn, useLiftScope} from "@agenta/ui/ui"
import {autoUpdate, flip, offset, shift, size, useFloating} from "@floating-ui/react"
import {useLexicalComposerContext} from "@lexical/react/LexicalComposerContext"
import {
    $createTextNode,
    $getSelection,
    $isRangeSelection,
    $isTextNode,
    $onUpdate,
    BLUR_COMMAND,
    COMMAND_PRIORITY_CRITICAL,
    KEY_ARROW_DOWN_COMMAND,
    KEY_ARROW_RIGHT_COMMAND,
    KEY_ARROW_UP_COMMAND,
    KEY_ENTER_COMMAND,
    KEY_ESCAPE_COMMAND,
    KEY_TAB_COMMAND,
    type LexicalNode,
} from "lexical"
import {createPortal} from "react-dom"

import {
    filterSections,
    flattenSections,
    isSameRun,
    readRun,
    runFollowsBoundary,
    runPatternFor,
    type LocatedRun,
    type MentionChipKind,
    type PaletteItem,
    type PaletteLevel,
    type PaletteSpec,
} from "../assets/palette"
import {$createMentionChipNode} from "../nodes/MentionChipNode"

import {PalettePanel} from "./PalettePanel"

interface CommandPalettePluginProps {
    palettes: PaletteSpec[]
    /** The composer box the menu spans and sits above. */
    anchorRef: React.RefObject<HTMLElement | null>
    /** Suppresses the menu without unmounting it (e.g. while dictating). */
    disabled?: boolean
    /** Touch: no key-hint footer, looser rows. */
    touch?: boolean
    /** A phone: no key hints, looser rows, 6px padding. */
    phone?: boolean
}

/** Everything written before this node within its block, across formatting-split siblings. */
const $textBeforeInBlock = (node: LexicalNode): string => {
    let text = ""
    for (let prev = node.getPreviousSibling(); prev; prev = prev.getPreviousSibling()) {
        text = prev.getTextContent() + text
    }
    return text
}

export function CommandPalettePlugin({
    palettes,
    anchorRef,
    disabled,
    touch,
    phone,
}: CommandPalettePluginProps) {
    const lift = useLiftScope()
    const t = useT(uiChatInputCatalog)
    const [editor] = useLexicalComposerContext()
    const [run, setRun] = useState<(LocatedRun & {query: string}) | null>(null)
    const [activeIndex, setActiveIndex] = useState(0)
    // Second levels opened from this run; any other run starts at the top again.
    const [levels, setLevels] = useState<PaletteLevel[]>([])
    // Which run was dismissed, and which the caret sits in now. Without the latch the next caret
    // move re-derives the same run and the menu springs back, so Escape would read as broken. Keyed
    // on PALETTE + POSITION, not on the run's text (a retyped trigger gives an identical query) and
    // not on mere existence (that leaks the dismissal onto the next run).
    const dismissedRef = useRef<LocatedRun | null>(null)
    const runRef = useRef<LocatedRun | null>(null)

    const matchers = useMemo(
        () =>
            palettes.map((spec) => ({
                spec,
                pattern: runPatternFor(spec.trigger, spec.allowSlashInQuery),
            })),
        [palettes],
    )
    const matchersRef = useRef(matchers)
    matchersRef.current = matchers

    const active = run ? palettes.find((p) => p.key === run.palette) : undefined
    const open = !!run && !!active && !disabled
    const query = run?.query ?? ""

    const level = levels.at(-1)
    const visibleSections = useMemo(() => {
        if (!open || !active) return []
        if (level) return filterSections(level.sections, query)
        return active.filterMode === "label"
            ? filterSections(active.sections, query)
            : active.sections
    }, [open, active, level, query])
    const items = useMemo(() => flattenSections(visibleSections), [visibleSections])
    const activeItem = items[activeIndex]

    const listId = useId()
    const optionId = useCallback((index: number) => `${listId}-opt-${index}`, [listId])

    const close = useCallback(() => {
        dismissedRef.current = runRef.current
        setRun(null)
    }, [])

    // Read the caret's run on every edit. Requiring a space (or the block start) before the trigger
    // is what keeps `and/or`, URLs, paths and email addresses from opening a menu mid-sentence.
    useEffect(() => {
        /** The run at the caret, or null when the caret isn't in one. */
        const $readCaretRun = () => {
            const selection = $getSelection()
            if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null
            const node = selection.anchor.getNode()
            // An emptied paragraph anchors on the element itself, not a text node.
            if (!$isTextNode(node)) return null
            const upToCaret = node.getTextContent().slice(0, selection.anchor.offset)
            const before = $textBeforeInBlock(node)
            let best: (LocatedRun & {query: string}) | null = null
            for (const {spec, pattern} of matchersRef.current) {
                const hit = readRun(upToCaret, pattern)
                if (!hit) continue
                // A run flush against the node start has to be judged against the rest of the
                // block, not the node: formatting splits a paragraph into siblings.
                if (!hit.afterSpace && !runFollowsBoundary(before)) continue
                if (!best || hit.start > best.start) {
                    best = {
                        palette: spec.key,
                        query: hit.query,
                        nodeKey: node.getKey(),
                        start: hit.start,
                    }
                }
            }
            return best
        }
        return editor.registerUpdateListener(({editorState}) => {
            editorState.read(() => {
                const next = $readCaretRun()
                runRef.current = next
                // Every path funnels through here: moving to a different run (or none) re-arms the
                // menu, editing within the dismissed one does not. An early return above would
                // strand the latch on.
                const suppressed = isSameRun(next, dismissedRef.current)
                if (!suppressed) dismissedRef.current = null
                setRun(!next || suppressed ? null : next)
            })
        })
    }, [editor])

    // Report the query to whichever host owns this palette's data. Guarded on the last VALUE
    // emitted: a host that rebuilds its spec in response would otherwise feed this effect a new
    // identity and have its own query echoed straight back at it.
    const emittedRef = useRef<{palette: string; query: string | null}>({palette: "", query: null})
    useEffect(() => {
        const next = {palette: run?.palette ?? "", query: run?.query ?? null}
        if (emittedRef.current.palette === next.palette && emittedRef.current.query === next.query)
            return
        emittedRef.current = next
        for (const {spec} of matchersRef.current) {
            spec.onQueryChange?.(spec.key === next.palette ? next.query : null)
        }
    }, [run])

    // A new result set re-homes the highlight: a second level on its current row, else the first row.
    const homeIndex = useMemo(
        () =>
            level && !run?.query
                ? Math.max(
                      0,
                      items.findIndex((item) => item.current),
                  )
                : 0,
        [items, level, run?.query],
    )
    useEffect(() => {
        setActiveIndex(homeIndex)
    }, [homeIndex, run?.palette, run?.query, level])

    useEffect(() => {
        setLevels([])
    }, [run?.palette, run?.nodeKey, run?.start])

    useEffect(() => {
        if (activeIndex > 0 && activeIndex >= items.length) setActiveIndex(0)
    }, [activeIndex, items.length])

    // Swaps only the caret's run, so `hello /model` keeps `hello`; `keepOpen` adds no separator.
    const replaceRun = useCallback(
        (text: string, chip?: {kind: MentionChipKind; label: string}, keepOpen = false) => {
            editor.update(() => {
                const selection = $getSelection()
                if (!$isRangeSelection(selection)) return
                const node = selection.anchor.getNode()
                if (!$isTextNode(node)) return
                const full = node.getTextContent()
                const caret = selection.anchor.offset
                const matcher = matchersRef.current.find(
                    (m) => m.spec.key === runRef.current?.palette,
                )
                const hit = matcher ? readRun(full.slice(0, caret), matcher.pattern) : null
                const start = hit ? hit.start : caret
                const tail = full.slice(caret)
                // One separator, never two: a run replaced mid-sentence already has whitespace after it.
                const pad = !keepOpen && text !== "" && !/^\s/.test(tail)
                if (!chip) {
                    const upToCaret = full.slice(0, start) + text + (pad ? " " : "")
                    node.setTextContent(upToCaret + tail)
                    node.select(upToCaret.length, upToCaret.length)
                    return
                }
                // The spacer keeps the caret out of the chip; a tail that starts with a space gives it up.
                node.setTextContent(full.slice(0, start) + (pad ? tail : tail.slice(1)))
                const chipNode = $createMentionChipNode(chip.kind, chip.label, text)
                const spacer = $createTextNode(" ")
                if (start === 0) node.insertBefore(chipNode)
                else if (start >= node.getTextContentSize()) node.insertAfter(chipNode)
                else node.splitText(start)[0].insertAfter(chipNode)
                chipNode.insertAfter(spacer)
                spacer.select(1, 1)
            })
        },
        [editor],
    )

    const select = useCallback(
        (item: PaletteItem) => {
            if (item.level) {
                const next = item.level
                setLevels((stack) => [...stack, next])
                if (active && run?.query) replaceRun(active.trigger, undefined, true)
                return
            }
            const text = item.kind === "insert" ? (item.insertText ?? item.label) : ""
            const chip =
                item.kind === "insert" && item.insertAs === "chip" && item.chip
                    ? {kind: item.chip, label: item.label}
                    : undefined
            replaceRun(text, chip)
            close()
            // After the edit lands: it takes focus back, which would close a menu opened here.
            const {onSelect} = item
            if (onSelect) editor.update(() => $onUpdate(onSelect))
        },
        [active, close, editor, replaceRun, run?.query],
    )

    // Types the row's query after the trigger, so the list shows what the row holds.
    const openRow = useCallback(
        (item: PaletteItem) => {
            if (active && item.openQuery)
                replaceRun(active.trigger + item.openQuery, undefined, true)
        },
        [active, replaceRun],
    )

    // Keyboard. Registered above SubmitPlugin's HIGH so a selection never leaks through as a send.
    useEffect(() => {
        if (!open) return
        // preventDefault too: returning true only stops Lexical, the caret still moves natively.
        const move = (event: KeyboardEvent | null, delta: number) => {
            if (!items.length) return false
            event?.preventDefault()
            setActiveIndex((i) => (i + delta + items.length) % items.length)
            return true
        }
        const unregister = [
            editor.registerCommand(
                KEY_ARROW_DOWN_COMMAND,
                (event) => move(event, 1),
                COMMAND_PRIORITY_CRITICAL,
            ),
            editor.registerCommand(
                KEY_ARROW_UP_COMMAND,
                (event) => move(event, -1),
                COMMAND_PRIORITY_CRITICAL,
            ),
            editor.registerCommand(
                KEY_ARROW_RIGHT_COMMAND,
                (event) => {
                    if (!activeItem?.openQuery) return false
                    event?.preventDefault()
                    openRow(activeItem)
                    return true
                },
                COMMAND_PRIORITY_CRITICAL,
            ),
            editor.registerCommand(
                KEY_ESCAPE_COMMAND,
                (event) => {
                    // Marked handled, so a panel or sheet around the field does not close too.
                    event?.preventDefault()
                    // A second level steps back without latching, so the run stays live.
                    if (levels.length) {
                        setLevels((stack) => stack.slice(0, -1))
                        return true
                    }
                    close()
                    return true
                },
                COMMAND_PRIORITY_CRITICAL,
            ),
            editor.registerCommand(
                KEY_ENTER_COMMAND,
                (event) => {
                    // Nothing matched: decline, so SubmitPlugin sends the text as written.
                    if (!activeItem) return false
                    event?.preventDefault()
                    select(activeItem)
                    return true
                },
                COMMAND_PRIORITY_CRITICAL,
            ),
            editor.registerCommand(
                KEY_TAB_COMMAND,
                (event) => {
                    // Shift+Tab still leaves the field.
                    if (!activeItem || event.shiftKey) return false
                    event.preventDefault()
                    if (activeItem.openQuery) openRow(activeItem)
                    else select(activeItem)
                    return true
                },
                COMMAND_PRIORITY_CRITICAL,
            ),
        ]
        return () => unregister.forEach((fn) => fn())
    }, [activeItem, close, editor, items.length, levels.length, open, openRow, select])

    // The menu spans the composer and sits above it, so it reads as part of the input rather than a
    // dropdown hanging off the caret.
    const {refs, floatingStyles, placement} = useFloating({
        open,
        placement: "top-start",
        middleware: [
            offset(6),
            flip({fallbackPlacements: ["bottom-start"]}),
            shift({padding: 8}),
            size({
                apply({rects, elements}) {
                    elements.floating.style.width = `${rects.reference.width}px`
                },
            }),
        ],
        whileElementsMounted: autoUpdate,
    })

    // Focus leaving the field closes the list, so it never floats over a pane opened on top.
    useEffect(() => {
        if (!open) return
        return editor.registerCommand(
            BLUR_COMMAND,
            (event) => {
                const to = event.relatedTarget as Node | null
                // Not `close()`: that latches like Escape, and the list must come back on the next key.
                if (!to || !refs.floating.current?.contains(to)) setRun(null)
                return false
            },
            COMMAND_PRIORITY_CRITICAL,
        )
    }, [editor, open, refs.floating])

    // A closing list keeps its last content and folds back toward the field, like the other menus.
    const lastPanel = useRef<ReactNode>(null)
    const lastKey = useRef<string | undefined>(undefined)
    const wasOpen = useRef(open)
    const [closing, setClosing] = useState(false)
    useLayoutEffect(() => {
        if (wasOpen.current && !open) setClosing(true)
        if (open) setClosing(false)
        wasOpen.current = open
    }, [open])
    const motionRef = useRef<HTMLDivElement>(null)
    const foldFrom = useRef<{opacity: number; transform: string} | null>(null)
    useEffect(() => {
        // No running fold (no animation support): finish the close at once.
        const node = motionRef.current
        if (closing && !node?.getAnimations?.().length) setClosing(false)
    }, [closing])

    useEffect(() => {
        refs.setReference(open || closing ? anchorRef.current : null)
    }, [anchorRef, closing, open, refs])

    // The field is a combobox while it has lists; focus stays in it, so it names the active option.
    useEffect(() => {
        const root = editor.getRootElement()
        if (!root) return
        root.setAttribute("role", "combobox")
        root.setAttribute("aria-autocomplete", "list")
        return () => {
            root.setAttribute("role", "textbox")
            root.removeAttribute("aria-autocomplete")
        }
    }, [editor])

    useEffect(() => {
        const root = editor.getRootElement()
        if (!root) return
        root.setAttribute("aria-expanded", String(open))
        if (open) root.setAttribute("aria-controls", listId)
        else root.removeAttribute("aria-controls")
        if (open && activeItem) root.setAttribute("aria-activedescendant", optionId(activeIndex))
        else root.removeAttribute("aria-activedescendant")
        return () => {
            root.removeAttribute("aria-expanded")
            root.removeAttribute("aria-controls")
            root.removeAttribute("aria-activedescendant")
        }
    }, [activeIndex, activeItem, editor, listId, open, optionId])

    if (open && active) {
        lastKey.current = active.key
        lastPanel.current = (
            <PalettePanel
                key={active.key}
                listId={listId}
                label={level?.label ?? active.label}
                query={query}
                sections={visibleSections}
                activeIndex={activeIndex}
                optionId={optionId}
                onHover={setActiveIndex}
                onSelect={select}
                onOpen={openRow}
                pickVerb={level?.pickVerb ?? active.pickVerb}
                loading={level ? false : active.loading}
                emptyText={active.emptyText?.(query)}
                emptyLabel={level ? undefined : active.emptyLabel}
                escVerb={level ? t("ui.chatInput.back") : undefined}
                top={
                    level ? (
                        // A second level: a 28px header; the whole row goes back one level.
                        <button
                            type="button"
                            onClick={() => setLevels((stack) => stack.slice(0, -1))}
                            aria-label={t("ui.chatInput.back")}
                            className="group flex h-7 w-full shrink-0 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent px-1 text-left text-meta font-medium text-foreground transition-colors duration-fast hover:bg-accent focus-ring"
                        >
                            <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground transition-colors duration-fast group-hover:text-foreground">
                                <CaretLeft size={14} aria-hidden />
                            </span>
                            <span className={LIFT.meta}>{level.label}</span>
                        </button>
                    ) : undefined
                }
                touch={touch || phone}
                phone={phone}
                hints={!touch && !phone}
            />
        )
    } else if (wasOpen.current && motionRef.current) {
        // The closing frame: the fold starts where the open motion is now, so a list closed while
        // it still unfolds does not jump to full opacity first. The DOM still shows the open frame.
        const style = getComputedStyle(motionRef.current)
        foldFrom.current = {
            opacity: Number(style.opacity || 1),
            transform: style.transform || "none",
        }
    } else if (!closing && !wasOpen.current) {
        // `wasOpen` still holds the last frame here, so the closing frame keeps the same nodes.
        return null
    }

    return createPortal(
        <div
            ref={refs.setFloating}
            {...lift}
            style={floatingStyles}
            className={cn("z-50", !open && "pointer-events-none")}
            // A click anywhere in the list keeps the caret in the field.
            onMouseDown={(event) => event.preventDefault()}
        >
            {/* The menus' motion (ag-overlay-motion): unfold on open, fold back on close. */}
            <div
                key={lastKey.current}
                ref={motionRef}
                style={open ? undefined : (foldFrom.current ?? undefined)}
                data-state={open ? "open" : "closed"}
                onAnimationEnd={(event) => {
                    if (!open && event.target === event.currentTarget) setClosing(false)
                }}
                className={cn(
                    "ag-overlay-motion",
                    placement.startsWith("top") ? "origin-bottom" : "origin-top",
                    // The fold holds its last frame until the list leaves, so it never flashes back.
                    !open && "[animation-fill-mode:forwards]",
                )}
            >
                {lastPanel.current}
            </div>
        </div>,
        document.body,
    )
}
