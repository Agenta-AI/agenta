import {useEffect, useState, type RefObject} from "react"

interface StickyState {
    sticky: boolean
    stuck: boolean
}

const FREE: StickyState = {sticky: true, stuck: false}

/** The nearest ancestor that scrolls up and down, or null. */
const scrollParentOf = (node: HTMLElement): HTMLElement | null => {
    for (let at = node.parentElement; at; at = at.parentElement) {
        const {overflowY} = getComputedStyle(at)
        if (overflowY === "auto" || overflowY === "scroll") return at
    }
    return null
}

/**
 * The dividers of one scroller, watched by two observers for all of them: where each one is
 * against the view, and whether it touches the top edge. The browser reports only changes, so
 * nothing is read while the reader scrolls.
 */
class Tracker {
    private readonly members = new Map<HTMLElement, (state: StickyState) => void>()
    private readonly below = new Map<HTMLElement, boolean>()
    private readonly atTop = new Map<HTMLElement, boolean>()
    private readonly place: IntersectionObserver
    private readonly edge: IntersectionObserver

    constructor(
        scroller: HTMLElement,
        private readonly onEmpty: () => void,
    ) {
        // The view grown far upward: a divider is "below" only once it passes the bottom edge,
        // so a jump from above to below still crosses it and is reported.
        this.place = new IntersectionObserver(
            (entries) => {
                for (const entry of entries)
                    this.below.set(entry.target as HTMLElement, !entry.isIntersecting)
                this.publish()
            },
            {root: scroller, rootMargin: "100000px 0px 0px 0px"},
        )
        // One pixel off the top: a divider that sits on the top edge is cut by it.
        this.edge = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    const view = entry.rootBounds
                    this.atTop.set(
                        entry.target as HTMLElement,
                        entry.isIntersecting && !!view && entry.boundingClientRect.top < view.top,
                    )
                }
                this.publish()
            },
            {root: scroller, rootMargin: "-1px 0px 0px 0px", threshold: [0, 1]},
        )
    }

    add(node: HTMLElement, notify: (state: StickyState) => void) {
        this.members.set(node, notify)
        this.place.observe(node)
        this.edge.observe(node)
        this.publish()
    }

    remove(node: HTMLElement) {
        this.members.delete(node)
        this.below.delete(node)
        this.atTop.delete(node)
        this.place.unobserve(node)
        this.edge.unobserve(node)
        if (this.members.size) this.publish()
        else {
            this.place.disconnect()
            this.edge.disconnect()
            this.onEmpty()
        }
    }

    /** A divider sticks only while the next one is still below the view. */
    private publish() {
        const order = [...this.members.keys()].sort((a, b) =>
            a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
        )
        order.forEach((node, at) => {
            const next = order[at + 1]
            const sticky = !next || (this.below.get(next) ?? true)
            const stuck = sticky && (this.atTop.get(node) ?? false)
            this.members.get(node)?.({sticky, stuck})
        })
    }
}

const trackers = new WeakMap<HTMLElement, Tracker>()

/**
 * Whether a divider may stick to the top: only while the next divider is still below the view.
 * While the next one is on screen nothing of this group sticks, and once it has scrolled past
 * above, its own group is over. Scrolling back up lets it stick again. `stuck` says it sits at
 * the top now, with messages scrolled under it.
 */
export const useStickyUntilNext = (ref: RefObject<HTMLElement | null>) => {
    const [state, setState] = useState(FREE)
    useEffect(() => {
        const node = ref.current
        const scroller = node ? scrollParentOf(node) : null
        if (!node || !scroller || typeof IntersectionObserver === "undefined") return undefined
        let tracker = trackers.get(scroller)
        if (!tracker) {
            tracker = new Tracker(scroller, () => trackers.delete(scroller))
            trackers.set(scroller, tracker)
        }
        tracker.add(node, (next) =>
            setState((now) =>
                now.sticky === next.sticky && now.stuck === next.stuck ? now : next,
            ),
        )
        const own = tracker
        return () => own.remove(node)
    }, [ref])
    return state
}
