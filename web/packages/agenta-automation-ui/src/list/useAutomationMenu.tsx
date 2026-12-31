import {useT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import type {RowMenuItem} from "@agenta/ui/composed"
import {
    ArrowClockwiseIcon as ArrowClockwise,
    PencilSimpleIcon as PencilSimple,
    TrashIcon as Trash,
} from "@agenta/ui/icons"
import {ClockCounterClockwise, Play, Power, Prohibit} from "@phosphor-icons/react"

import type {Automation} from "../automationModel"

import {automationMenu, type AutomationMenuAction} from "./automationMenu"
import type {AutomationRowHost} from "./AutomationRow"

/** An automation's ··· menu, in a list or on a card. An app trigger that is not saved yet has every row off. */
export const useAutomationMenu = (
    automation: Automation,
    host: AutomationRowHost,
    onRunNow: () => void,
): {items: RowMenuItem[]; disabledReason?: string} => {
    const t = useT(automationsPanelCatalog)
    const items: Record<AutomationMenuAction, RowMenuItem> = {
        runNow: {
            key: "runNow",
            label: t("automations.panel.runNow"),
            icon: <Play aria-hidden />,
            opensPicker: automation.kind === "event" && host.runNow.kind === "playground",
            onSelect: onRunNow,
        },
        runHistory: {
            key: "runHistory",
            label: t("automations.panel.runHistory"),
            icon: <ClockCounterClockwise aria-hidden />,
            onSelect: () => host.onOpenRuns(automation),
        },
        edit: {
            key: "edit",
            label: t("automations.panel.edit"),
            icon: <PencilSimple aria-hidden />,
            onSelect: () => host.onOpen(automation),
        },
        toggle: {
            key: "toggle",
            label: automation.isActive
                ? t("automations.panel.switchOff")
                : t("automations.panel.switchOn"),
            icon: <Power aria-hidden />,
            onSelect: () => void host.actions.setActive(automation, !automation.isActive),
        },
        refresh: {
            key: "refresh",
            label: t("automations.panel.refresh"),
            icon: <ArrowClockwise aria-hidden />,
            onSelect: () => void host.actions.refresh(automation),
        },
        revoke: {
            key: "revoke",
            label: t("automations.panel.revoke"),
            icon: <Prohibit aria-hidden />,
            onSelect: () => void host.actions.revoke(automation),
        },
        delete: {
            key: "delete",
            label: t("automations.panel.delete"),
            icon: <Trash aria-hidden />,
            tone: "destructive",
            onSelect: () => host.onDelete(automation),
        },
    }
    return {
        items: automationMenu(automation, host.canEdit).map((action) => items[action]),
        disabledReason: automation.id ? undefined : t("automations.panel.notSavedYet"),
    }
}
