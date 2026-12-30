import {useEffect, useRef, useState} from "react"

/** A marker that calls `load` in view; observed again after each page, also one that adds no row. */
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
