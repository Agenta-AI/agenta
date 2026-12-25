import {useCallback, useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {usePaneToast, type PaneLoad} from "@agenta/ui/pane"

import type {Automation} from "../automationModel"

import {EventSourcePicker} from "./EventSourcePicker"
import {eventRunText, usePlaygroundRun} from "./playgroundRun"
import {loadRecentEvents, waitForEvent, type SampledEvent} from "./sampledEvents"

/** "Run now" of an app trigger: pick a recent event, or wait for a new one, then run with it. */
export const EventRunPicker = ({
    automation,
    label,
    revisionId,
    waitOnOpen,
    onClose,
    onWaitAgain,
}: {
    automation: Automation
    /** The row's name, for the run's own text. */
    label: string
    revisionId: string | null
    /** "Try again" after no event came: wait at once. */
    waitOnOpen: boolean
    onClose: () => void
    onWaitAgain: () => void
}) => {
    const t = useT(automationsPanelCatalog, commonCatalog)
    const toast = usePaneToast()
    const start = usePlaygroundRun(revisionId)
    const {id, eventKey} = automation
    const [recent, setRecent] = useState<PaneLoad<SampledEvent[]>>({kind: "loading"})
    const [waiting, setWaiting] = useState(false)
    const wait = useRef<AbortController | null>(null)

    const load = useCallback(() => {
        setRecent({kind: "loading"})
        loadRecentEvents(id, label).then(
            (value) => setRecent({kind: "ready", value}),
            () =>
                setRecent({
                    kind: "error",
                    title: t("automations.panel.eventsFailed"),
                    onRetry: load,
                }),
        )
    }, [id, label, t])

    const pick = (event: SampledEvent) => {
        onClose()
        start(eventRunText(label, eventKey, event.payload))
    }

    const stop = () => {
        wait.current?.abort()
        wait.current = null
        setWaiting(false)
    }

    const startWait = () => {
        const current = new AbortController()
        wait.current = current
        setWaiting(true)
        waitForEvent(id, label, current.signal).then(
            (event) => {
                if (current.signal.aborted) return
                if (event) return pick(event)
                onClose()
                toast.show({
                    kind: "info",
                    text: t("automations.panel.noEventYet"),
                    action: {label: t("common.tryAgain"), onSelect: onWaitAgain},
                })
            },
            () => {
                if (current.signal.aborted) return
                stop()
                toast.show({kind: "error", text: t("automations.panel.checkEventsFailed")})
            },
        )
    }

    const opened = useRef({load, startWait, waitOnOpen})
    useEffect(() => {
        const {load: loadNow, startWait: waitNow, waitOnOpen: again} = opened.current
        loadNow()
        if (again) waitNow()
        return () => wait.current?.abort()
    }, [])

    return (
        <EventSourcePicker
            recent={recent}
            waiting={waiting}
            onWait={startWait}
            onStop={stop}
            onPick={pick}
            onClose={onClose}
        />
    )
}
