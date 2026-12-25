import {useEffect, useRef, useState} from "react"

/**
 * A marker that calls `load` when it scrolls into view. Observed again after each page, so a page
 * that adds no row (a filter hides it) still asks for the next.
 */
export const useLoadAtEnd = (enabled: boolean, load: () => void) => {
    const [marker, setMarker] = useState<HTMLDivElement | null>(null)
    const latest = useRef(load)
    latest.current = load
    useEffect(() => {
        if (!enabled || !marker || typeof IntersectionObserver === "undefined") return
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) latest.current()
        })
        observer.observe(marker)
        return () => observer.disconnect()
    }, [enabled, marker])
    return setMarker
}
