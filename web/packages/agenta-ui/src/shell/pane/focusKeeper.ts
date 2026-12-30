import {
    createContext,
    useContext,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type RefCallback,
} from "react"

/** The focus can be there for a while; what had it in the pane gets it back. */
const LAYER =
    '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[data-pane-toaster]'
const VIEW = "[data-view-top],[data-pane-view],[data-view-body]"
const GROUP = '[data-slot="list-group"]'
const ROW = "[data-group-row]"
const CONTROL =
    'button,a[href],input,textarea,select,[contenteditable="true"],[tabindex]:not([tabindex="-1"])'

export interface FocusKeeper {
    /** Gives the focus to `target`; when it cannot take it yet, to the view until it can. */
    give: (target: HTMLElement | null | undefined) => void
    /** A dialog closed and what opened it is gone. */
    restore: () => void
}

/** What had the focus, noted while it is still in the page. */
interface Held {
    node: HTMLElement
    row: HTMLElement | null
    group: HTMLElement | null
    home: Home | null
}
/** A name that a new copy of the same thing also has. */
interface Home {
    attribute: "data-focus-key" | "data-config-section"
    value: string
}
/** Where a node was before it left. */
interface Place {
    parent: Node
    next: Node | null
    /** A screen that left as a whole, not one row or group of it. */
    screen: boolean
}

/** By the `focusName` of a page: the key that had the focus when the page left for one of its items. */
const pageHomes = new Map<string, string>()

const isUsable = (node: HTMLElement) =>
    node.isConnected &&
    !node.matches(":disabled") &&
    !node.closest("[inert]") &&
    (node.checkVisibility?.() ?? true)

const controlOf = (box: HTMLElement): HTMLElement | undefined =>
    [box, ...box.querySelectorAll<HTMLElement>(CONTROL)].find(
        (node) => node.matches(CONTROL) && isUsable(node),
    )

const homeOf = (node: HTMLElement): Home | null => {
    const keyed = node.closest<HTMLElement>("[data-focus-key]")?.dataset.focusKey
    if (keyed) return {attribute: "data-focus-key", value: keyed}
    const section = node.closest<HTMLElement>("[data-config-section]")?.dataset.configSection
    return section ? {attribute: "data-config-section", value: section} : null
}

const findHome = ({attribute, value}: Home): HTMLElement | undefined => {
    const box = [...document.querySelectorAll<HTMLElement>(`[${attribute}]`)].find(
        (node) => node.getAttribute(attribute) === value,
    )
    return box && controlOf(box)
}

/**
 * Keeps the focus in one pane or page. When the control that has it goes away, the focus goes to
 * the same row, the next row, the row before, the "+" of the section, or the view. A control that is
 * only off for a while (it saves) gets it back.
 */
const keepFocus = (root: HTMLElement, name: string | undefined) => {
    let held: Held | null = null
    let place: Place | null = null
    /** What came with the last change: the row that the person moved to another list is in it. */
    let fresh: readonly Node[] = []
    /** Where the focus belongs once it is on screen again. */
    let away: Home | null = null
    /** The view that has the focus in place of `held` or `away`. */
    let stand: HTMLElement | null = null
    let giving = false
    let frame = 0
    /** The keyed control outside the root that had the focus: the header of a page. */
    let outside: Home | null = null

    const kept = name === undefined ? undefined : pageHomes.get(name)
    if (kept) away = {attribute: "data-focus-key", value: kept}

    const focus = (node: HTMLElement) => {
        giving = true
        node.focus({preventScroll: true})
        giving = false
        return document.activeElement === node
    }
    const hold = (node: HTMLElement) => {
        held = {
            node,
            row: node.closest<HTMLElement>(ROW),
            group: node.closest<HTMLElement>(GROUP),
            home: homeOf(node),
        }
        place = null
        stand = null
    }
    const move = (node: HTMLElement) => {
        if (!focus(node)) return false
        hold(node)
        return true
    }
    const standIn = () => {
        const views = [root, ...root.querySelectorAll<HTMLElement>(VIEW)]
        for (const view of views.reverse()) {
            if (isUsable(view) && focus(view)) {
                stand = view
                return
            }
        }
    }

    const isInLayer = (node: Element | null) => {
        const layer = node?.closest(LAYER)
        return Boolean(layer && !layer.contains(root))
    }
    const isAfter = (node: HTMLElement) => {
        const from = held?.row?.isConnected ? held.row : (place?.next ?? null)
        if (from) {
            if (from === node || from.contains(node)) return from !== held?.row
            return Boolean(from.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)
        }
        const parent = place?.parent
        return Boolean(
            parent &&
            !parent.contains(node) &&
            parent.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING,
        )
    }
    const rowNear = (scope: ParentNode) => {
        const rows = [...scope.querySelectorAll<HTMLElement>(ROW)].filter(
            (row) => row !== held?.row && controlOf(row),
        )
        const before = rows.filter((row) => !fresh.some((node) => node.contains(row)))
        const row = before.find(isAfter) ?? before.at(-1) ?? rows.find(isAfter) ?? rows.at(-1)
        return row && controlOf(row)
    }
    const nextOf = ({group}: Held): HTMLElement | undefined => {
        if (!group || place?.screen) return undefined
        const inGroup =
            group.isConnected &&
            (rowNear(group) ??
                [...group.querySelectorAll<HTMLElement>('[data-slot="group-label"]')]
                    .map(controlOf)
                    .find((node) => node !== undefined))
        if (inGroup) return inGroup
        const views = [...root.querySelectorAll<HTMLElement>(VIEW)].filter(isUsable)
        return rowNear(views.at(-1) ?? root)
    }

    const remember = ({node, home}: Held) => {
        if (node.isConnected || !home) return
        if (away?.attribute === "data-focus-key" && away.value !== home.value) return
        away = home
    }

    /** Runs after each change of the page: is the focus still where a person can use it? */
    const settle = () => {
        cancelAnimationFrame(frame)
        if (!isUsable(root)) return
        const active = document.activeElement
        if (isInLayer(active)) {
            // The layer gives the focus back itself; what it gives it to may be gone.
            if (held && !isUsable(held.node)) frame = requestAnimationFrame(settle)
            return
        }
        const free =
            !active || active === document.body || active === held?.node || active === stand
        const back = away && findHome(away)
        if (back) {
            const wanted = free && (!held || !isUsable(held.node) || active === stand)
            away = null
            if (wanted && move(back)) return
        }
        if (!free) return
        if (!held) {
            if (away && active !== stand) standIn()
            return
        }
        const {node, row} = held
        if (isUsable(node)) {
            if (active !== node) focus(node)
            stand = null
            return
        }
        const leaves = !(row ?? node).isConnected || Boolean(row?.closest("[inert]"))
        if (!leaves) {
            const same = row && controlOf(row)
            if (same ? !move(same) : active !== stand) standIn()
            return
        }
        remember(held)
        const again = away && !held.group?.isConnected ? findHome(away) : undefined
        if (again) away = null
        const next = again ?? nextOf(held)
        if (next && move(next)) {
            // In reach, but maybe not in sight.
            next.scrollIntoView?.({block: "nearest"})
            return
        }
        // What stood here may come back under its name (a section that loads again).
        held = null
        if (active !== stand) standIn()
    }

    const observer = new MutationObserver((records) => {
        const anchor = held?.row ?? held?.node
        if (anchor && !anchor.isConnected)
            for (const {target, removedNodes, nextSibling} of records)
                for (const node of removedNodes) {
                    const at = {parent: target, next: nextSibling}
                    if (node.contains(anchor))
                        place = {
                            ...at,
                            screen:
                                node instanceof Element &&
                                !node.matches(GROUP) &&
                                node.querySelector(GROUP) !== null,
                        }
                    else if (place && node.contains(place.parent)) place = {...place, ...at}
                    else if (place && node === place.next) place = {...place, next: nextSibling}
                }
        fresh = records.flatMap(({addedNodes}) => [...addedNodes])
        settle()
        fresh = []
    })

    const onFocusIn = ({target}: FocusEvent) => {
        if (giving || !(target instanceof HTMLElement) || isInLayer(target)) return
        if (held) remember(held)
        if (root.contains(target)) {
            hold(target)
            outside = null
            return
        }
        held = null
        stand = null
        // The header of a page is outside its pane.
        if (name !== undefined) outside = homeOf(target)
    }
    const onFocusOut = ({target}: FocusEvent) => {
        queueMicrotask(() => {
            // A press on nothing: the person let it go.
            if (
                held?.node === target &&
                isUsable(held.node) &&
                document.activeElement === document.body
            )
                held = null
        })
    }

    document.addEventListener("focusin", onFocusIn)
    document.addEventListener("focusout", onFocusOut)
    observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["inert", "disabled"],
    })
    settle()

    return {
        give: (target: HTMLElement | null | undefined) => {
            const active = document.activeElement
            const elsewhere =
                active && !active.contains(root) && !root.contains(active) && !isInLayer(active)
            // The person works outside the pane.
            if (elsewhere && active !== target) return
            if (target?.isConnected && move(target)) return
            if (target?.isConnected) hold(target)
            standIn()
            // What hid it can leave one commit later (the page's header).
            frame = requestAnimationFrame(settle)
        },
        restore: () => {
            if (held) settle()
            else standIn()
        },
        disconnect: () => {
            cancelAnimationFrame(frame)
            observer.disconnect()
            document.removeEventListener("focusin", onFocusIn)
            document.removeEventListener("focusout", onFocusOut)
            if (name === undefined) return
            const home = held?.home ?? outside
            if (home?.attribute === "data-focus-key") pageHomes.set(name, home.value)
            else pageHomes.delete(name)
        },
    }
}

const FocusKeeperContext = createContext<FocusKeeper | null>(null)
export const FocusKeeperProvider = FocusKeeperContext.Provider

/** Null outside a pane. */
export const useFocusKeeper = () => useContext(FocusKeeperContext)

/** For the root element of a pane or a page; it takes `tabIndex={-1}`, as the last place to go. */
export function useKeepsFocus(name?: string): {
    ref: RefCallback<HTMLDivElement>
    keeper: FocusKeeper
} {
    const [root, setRoot] = useState<HTMLDivElement | null>(null)
    const current = useRef<ReturnType<typeof keepFocus> | null>(null)
    useLayoutEffect(() => {
        if (!root) return
        const kept = keepFocus(root, name)
        current.current = kept
        return () => {
            current.current = null
            kept.disconnect()
        }
    }, [root, name])
    const keeper = useMemo<FocusKeeper>(
        () => ({
            give: (target) => current.current?.give(target),
            restore: () => current.current?.restore(),
        }),
        [],
    )
    return {ref: setRoot, keeper}
}
