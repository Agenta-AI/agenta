import {useMemo} from "react"

import {SimpleTooltip} from "@agenta/ui/composed"

const DOTS = "..."
let canvas: CanvasRenderingContext2D | null = null

const widthOf = (text: string, font: string): number => {
    canvas ??= document.createElement("canvas").getContext("2d")
    if (!canvas) return 0
    canvas.font = font
    return canvas.measureText(text).width
}

/** The start and the end of a name that does not fit: "refun...olicy.md". */
const cutMiddle = (name: string, fits: (text: string) => boolean): string => {
    if (fits(name)) return name
    for (let kept = name.length - 1; kept > 2; kept--) {
        // The end keeps the extension, so it gets the larger half.
        const start = Math.floor(kept * 0.4)
        const text =
            name.slice(0, start).trimEnd() + DOTS + name.slice(name.length - (kept - start))
        if (fits(text)) return text
    }
    return name
}

/** A one-line name in `width` px, cut in the middle, whole in a tooltip. */
export function MiddleName({
    name,
    width,
    fontSize,
    className,
}: {
    name: string
    width: number
    fontSize: number
    className?: string
}) {
    const shown = useMemo(() => {
        const {fontFamily} = getComputedStyle(document.body)
        const font = `400 ${fontSize}px ${fontFamily}`
        return cutMiddle(name, (text) => widthOf(text, font) <= width)
    }, [name, width, fontSize])
    return (
        <SimpleTooltip title={shown === name ? undefined : name}>
            <span aria-label={name} className={className}>
                {shown}
            </span>
        </SimpleTooltip>
    )
}
