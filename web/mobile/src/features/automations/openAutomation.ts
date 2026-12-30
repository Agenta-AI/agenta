import {useEffect} from "react"

import {atom, useSetAtom} from "jotai"

/** The automation an open view shows; the session's link follows it. */
export const openAutomationAtom = atom<string | null>(null)

export const useReportOpenAutomation = (automationId: string) => {
    const setOpen = useSetAtom(openAutomationAtom)
    useEffect(() => {
        setOpen(automationId)
        return () => setOpen((current) => (current === automationId ? null : current))
    }, [automationId, setOpen])
}
