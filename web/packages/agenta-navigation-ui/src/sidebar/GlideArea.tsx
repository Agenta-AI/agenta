import {useRef, type ComponentProps, type PointerEvent} from "react"

import {cn} from "@agenta/ui/ui"

/** Marks a row the fill can stand on. */
export const GLIDE_ROW = {"data-glide-row": ""}

/** One area of rows with one hover fill, which glides from row to row and fades on leave. */
export const GlideArea = ({children, className, ...props}: ComponentProps<"div">) => {
    const fill = useRef<HTMLSpanElement>(null)

    const leave = () => {
        if (fill.current) fill.current.dataset.shown = "false"
    }
    const follow = (event: PointerEvent<HTMLDivElement>) => {
        if (event.pointerType === "touch" || !(event.target instanceof Element) || !fill.current)
            return
        // A menu of this area stands outside its box, yet its events arrive here.
        if (!event.currentTarget.contains(event.target)) return leave()
        if (event.target.closest("[data-own-hover]")) return leave()
        const row = event.target.closest<HTMLElement>("[data-glide-row]")
        if (!row || !event.currentTarget.contains(row)) return
        const area = event.currentTarget.getBoundingClientRect()
        const box = row.getBoundingClientRect()
        // The first show lands on its row; it does not fly in from the last one.
        fill.current.dataset.jump = String(fill.current.dataset.shown !== "true")
        Object.assign(fill.current.style, {
            width: `${box.width}px`,
            height: `${box.height}px`,
            transform: `translate(${box.left - area.left}px, ${box.top - area.top}px)`,
        })
        fill.current.dataset.shown = "true"
    }
    return (
        <div
            {...props}
            className={cn("ag-sb-area", className)}
            onPointerOver={follow}
            onPointerLeave={leave}
        >
            <span ref={fill} aria-hidden className="ag-sb-glide" />
            {children}
        </div>
    )
}
