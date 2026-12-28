import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from "react"

import {createPortal} from "react-dom"

const SLOT = "data-list-action-slot"

/** A place the list's own control can stand: one in each heading, or one over a list with none. */
export const ListActionSlot = () => <span {...{[SLOT]: ""}} className="ag-sb-slot" />

/** The slot of the heading on top: the first one that has not scrolled away. */
const leadSlot = (area: Element, scroller: Element) => {
    const slots = [...area.querySelectorAll(`[${SLOT}]`)]
    const {top} = scroller.getBoundingClientRect()
    return (
        slots.find((slot) => {
            const heading = slot.closest(".ag-sb-heading")
            return !heading || heading.getBoundingClientRect().bottom > top
        }) ?? slots[0]
    )
}

/**
 * The list's own control (the filter, or search). It is part of the heading on top, so it sticks,
 * leaves and takes its room with it. Its box moves between headings; React keeps its open menu.
 */
export const ListAction = ({children}: {children: ReactNode}) => {
    const anchor = useRef<HTMLSpanElement>(null)
    const [box, setBox] = useState<HTMLElement | null>(null)
    useEffect(() => {
        const element = document.createElement("span")
        element.className = "ag-sb-list-action"
        setBox(element)
    }, [])

    const place = useRef(() => {})
    // After every render: the heading that held it may be gone.
    useLayoutEffect(() => {
        place.current = () => {
            const area = anchor.current?.closest(".ag-sb-sessions")
            const scroller = area?.closest("[data-sb-scroll]")
            if (!box || !area || !scroller) return
            const slot = leadSlot(area, scroller)
            if (!slot || box.parentElement === slot) return
            // A node that moves loses the focus.
            const focused = box.contains(document.activeElement) ? document.activeElement : null
            slot.append(box)
            if (focused instanceof HTMLElement) focused.focus({preventScroll: true})
        }
        place.current()
    })
    useEffect(() => {
        const scroller = anchor.current?.closest("[data-sb-scroll]")
        const onScroll = () => place.current()
        scroller?.addEventListener("scroll", onScroll, {passive: true})
        return () => scroller?.removeEventListener("scroll", onScroll)
    }, [])

    return (
        <>
            <span ref={anchor} hidden />
            {box ? createPortal(children, box) : null}
        </>
    )
}
