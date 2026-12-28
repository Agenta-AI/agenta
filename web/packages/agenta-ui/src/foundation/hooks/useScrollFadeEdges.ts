import {useEffect, type RefObject} from "react"

import {stuckHeadInset} from "./scrollHeads"

/**
 * Drives `.ag-scroll-fade` on a scroll box, or `.ag-scroll-fade-x` with `axis: "x"`;
 * `insetSelector` names a sticky heading; the top fade starts under it.
 */
export const useScrollFadeEdges = (
    ref: RefObject<HTMLElement | null>,
    {
        enabled = true,
        insetSelector,
        axis = "y",
    }: {enabled?: boolean; insetSelector?: string; axis?: "x" | "y"} = {},
) => {
    useEffect(() => {
        const box = ref.current
        if (!box || !enabled) return
        const sync = () => {
            if (axis === "x") {
                const {scrollLeft, scrollWidth, clientWidth} = box
                box.dataset.fadeLeft = String(scrollLeft > 1)
                box.dataset.fadeRight = String(scrollWidth - clientWidth - scrollLeft > 1)
                return
            }
            const {scrollTop, scrollHeight, clientHeight} = box
            // 1px slack: fractional zoom stops scrollTop just short of the end.
            box.dataset.fadeTop = String(scrollTop > 1)
            box.dataset.fadeBottom = String(scrollHeight - clientHeight - scrollTop > 1)
            box.style.setProperty("--ag-fade-inset", `${stuckHeadInset(box, insetSelector)}px`)
        }
        sync()
        box.addEventListener("scroll", sync, {passive: true})
        // Content loads and resizes without a scroll event.
        const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync)
        const observeChildren = () => {
            for (const child of Array.from(box.children)) observer?.observe(child)
        }
        observer?.observe(box)
        observeChildren()
        // A replaced child (a re-keyed body) must be watched too.
        const children =
            typeof MutationObserver === "undefined"
                ? null
                : new MutationObserver(() => {
                      observeChildren()
                      sync()
                  })
        children?.observe(box, {childList: true})
        return () => {
            box.removeEventListener("scroll", sync)
            observer?.disconnect()
            children?.disconnect()
            delete box.dataset.fadeTop
            delete box.dataset.fadeBottom
            delete box.dataset.fadeLeft
            delete box.dataset.fadeRight
            box.style.removeProperty("--ag-fade-inset")
        }
    }, [ref, enabled, insetSelector, axis])
}
