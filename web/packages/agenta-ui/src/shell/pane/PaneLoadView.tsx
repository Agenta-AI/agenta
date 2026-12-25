import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {LockSimpleIcon} from "@phosphor-icons/react"

import {EmptyBlock} from "../../composed/feedback/empty-block"
import {ErrorBlock} from "../../composed/feedback/error-block"
import {cn} from "../../foundation/utils/cn"

import {PANE} from "./pane-metrics"
import type {PaneLoad} from "./types"

export interface PaneLoadViewProps<T> {
    load: PaneLoad<T>
    /** What loads, for screen readers ("Loading secrets"). */
    label: string
    /** The shape of the loaded content. */
    skeleton: ReactNode
    /** In a `PaneBody` with `mode="fill"`: the content scrolls inside itself. */
    fill?: boolean
    children: (value: T) => ReactNode
}

/** A view's content for each state of its load; loaded content fades in over the skeleton's place. */
export function PaneLoadView<T>({load, label, skeleton, fill, children}: PaneLoadViewProps<T>) {
    const t = useT(paneCatalog)
    // Data that was there on the first paint does not fade.
    const [waited, setWaited] = useState(load.kind !== "ready")
    if (load.kind !== "ready" && !waited) setWaited(true)
    const box = cn("flex min-w-0 flex-1 flex-col", fill && "min-h-0", PANE.stack)
    switch (load.kind) {
        case "loading":
            return (
                <div role="status" aria-busy aria-label={label} className={box}>
                    {skeleton}
                </div>
            )
        case "error":
            return (
                <ErrorBlock
                    title={load.title}
                    description={load.description}
                    onRetry={load.onRetry}
                    retrying={load.retrying}
                />
            )
        case "no-access":
            return (
                <EmptyBlock
                    icon={<LockSimpleIcon />}
                    title={t("ui.pane.noAccess")}
                    description={load.description ?? t("ui.pane.noAccessHint")}
                />
            )
        case "ready":
            return <div className={cn(box, waited && "ag-pane-swap")}>{children(load.value)}</div>
    }
}
