// Paints open drafts via the CSS Custom Highlight API: no DOM surgery for React to wipe.
import {useEffect} from "react"

/** "comment": the plain selected fill of a commented file. */
export type DraftLook = "quote" | "comment"

const NAMES: Record<DraftLook, string> = {quote: "agenta-quote", comment: "agenta-comment"}
const STYLE_ID = "agenta-quote-highlight-styles"

// Shared by every layer, so one pane's draft never erases another's.
const painted: Record<DraftLook, Set<Range>> = {quote: new Set(), comment: new Set()}

const supported = () => typeof CSS !== "undefined" && "highlights" in CSS

const ensureStyles = () => {
    if (document.getElementById(STYLE_ID)) return
    const style = document.createElement("style")
    style.id = STYLE_ID
    style.textContent = `::highlight(${NAMES.quote}) {
    background-color: color-mix(in srgb, var(--primary, #1668dc) 16%, transparent);
    text-decoration: underline 2px var(--primary, #1668dc);
    text-underline-offset: 3px;
}
::highlight(${NAMES.comment}) {
    background-color: var(--selected);
}`
    document.head.appendChild(style)
}

const repaint = (look: DraftLook) => {
    const highlights = (CSS as unknown as {highlights: Map<string, unknown>}).highlights
    if (painted[look].size === 0) {
        highlights.delete(NAMES[look])
        return
    }
    const Ctor = (window as unknown as {Highlight: new (...r: Range[]) => unknown}).Highlight
    highlights.set(NAMES[look], new Ctor(...painted[look]))
}

export const useDraftHighlight = (range: Range | null, look: DraftLook) => {
    useEffect(() => {
        if (!range || !supported()) return
        ensureStyles()
        painted[look].add(range)
        repaint(look)
        return () => {
            painted[look].delete(range)
            repaint(look)
        }
    }, [range, look])
}
