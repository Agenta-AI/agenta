import {useT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {EmptyRow, ListGroup, ListRowSkeleton, type GroupLabelProps} from "@agenta/ui/composed"
import type {PaneLoad} from "@agenta/ui/pane"
import {LockSimple} from "@phosphor-icons/react"

import type {Automation} from "../automationModel"
import {LoadErrorRow} from "../LoadErrorRow"

import {AutomationRow, type AutomationRowHost} from "./AutomationRow"

export type AutomationGroupLabel = Pick<GroupLabelProps, "children" | "action">
type FailedLoad = Extract<PaneLoad<Automation[]>, {kind: "error" | "no-access"}>

export const failedLoad = (load: PaneLoad<Automation[]>): FailedLoad | null =>
    load.kind === "error" || load.kind === "no-access" ? load : null

export const isRetrying = (loads: PaneLoad<Automation[]>[]) =>
    loads.some((load) => load.kind === "error" && load.retrying)

/** Why rows are not there: a read that failed, with Retry, or no access to any of them. */
export const AutomationFailedRow = ({text, loads}: {text: string; loads: FailedLoad[]}) => {
    const t = useT(paneCatalog)
    const retries = loads.flatMap((load) => (load.kind === "error" ? [load.onRetry] : []))
    return retries.length ? (
        <LoadErrorRow
            text={text}
            onRetry={() => retries.forEach((retry) => retry())}
            retrying={isRetrying(loads)}
        />
    ) : (
        <EmptyRow icon={<LockSimple />}>{t("ui.pane.noAccess")}</EmptyRow>
    )
}

/** One group of automations: its rows, or why they are not there. No rows: nothing. */
export const AutomationGroup = ({
    load,
    label,
    labelAbove = false,
    failedText,
    foldKey,
    host,
}: {
    load: PaneLoad<Automation[]>
    label: AutomationGroupLabel
    /** The caller draws the label; the group only has its name. */
    labelAbove?: boolean
    /** Of a read that failed. */
    failedText?: string
    /** See `ListGroup`: a new value swaps the rows at once. */
    foldKey: string
    host: AutomationRowHost
}) => {
    const t = useT(automationsPanelCatalog, automationsScreensCatalog)
    const head = labelAbove ? {"aria-label": label.children} : {label}
    switch (load.kind) {
        case "loading":
            return (
                <div role="status" aria-busy aria-label={t("automations.panel.loading")}>
                    <ListGroup lines={2} {...head}>
                        <ListRowSkeleton lines={2} />
                        <ListRowSkeleton lines={2} index={1} />
                    </ListGroup>
                </div>
            )
        case "error":
        case "no-access":
            return (
                <ListGroup {...head}>
                    <AutomationFailedRow
                        text={failedText ?? t("automations.screens.loadFailed")}
                        loads={[load]}
                    />
                </ListGroup>
            )
        case "ready":
            // With no rows the group draws nothing, once its last one has folded.
            return (
                <ListGroup lines={2} foldKey={foldKey} {...head}>
                    {load.value.map((automation, index) => (
                        <AutomationRow
                            key={automation.id || index}
                            automation={automation}
                            host={host}
                        />
                    ))}
                </ListGroup>
            )
    }
}
