import {useEffect, useRef} from "react"

/** Re-run `cb` when the root theme changes: the class on `<html>`, its style, or the OS scheme. */
export const useRootThemeChange = (cb: () => void) => {
    const latest = useRef(cb)
    latest.current = cb
    useEffect(() => {
        if (typeof document === "undefined") return
        const observer = new MutationObserver(() => latest.current())
        observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "data-theme", "style"],
        })
        const query = window.matchMedia?.("(prefers-color-scheme: dark)")
        const onScheme = () => latest.current()
        query?.addEventListener("change", onScheme)
        return () => {
            observer.disconnect()
            query?.removeEventListener("change", onScheme)
        }
    }, [])
}
