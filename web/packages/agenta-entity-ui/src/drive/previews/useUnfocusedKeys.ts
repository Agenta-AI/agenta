import {useEffect, useRef} from "react"

/** Keys pressed while nothing holds the focus: the file on screen takes them. */
export const useUnfocusedKeys = (onKey: (key: string) => boolean) => {
    const latest = useRef(onKey)
    latest.current = onKey
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.target !== document.body || event.defaultPrevented) return
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
            if (latest.current(event.key)) event.preventDefault()
        }
        document.addEventListener("keydown", onKeyDown)
        return () => document.removeEventListener("keydown", onKeyDown)
    }, [])
}
