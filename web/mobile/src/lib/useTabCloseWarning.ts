import {useEffect, useRef} from "react"

/**
 * Asks the browser to warn before a tab close or a reload while `isDirty()` is true. The
 * browser shows its own leave dialog; a page cannot change its text. `isDirty` is read when the
 * tab closes, so it can read refs.
 */
export const useTabCloseWarning = (isDirty: () => boolean) => {
    const dirtyRef = useRef(isDirty)
    dirtyRef.current = isDirty
    useEffect(() => {
        const onBeforeUnload = (event: BeforeUnloadEvent) => {
            if (!dirtyRef.current()) return
            event.preventDefault()
            event.returnValue = ""
        }
        window.addEventListener("beforeunload", onBeforeUnload)
        return () => window.removeEventListener("beforeunload", onBeforeUnload)
    }, [])
}
