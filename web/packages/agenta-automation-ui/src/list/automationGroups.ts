import type {Automation} from "../automationModel"
import type {AppOfConnection} from "../pickers/useConnectionApps"

export interface EventGroup {
    key: string
    /** Null: all app triggers are one group. */
    label: string | null
    automations: Automation[]
}

/**
 * App triggers in the order of their apps. When one app has two accounts, the logo alone cannot
 * tell its rows apart, so each app and account is a group of its own.
 */
export const eventGroups = (events: Automation[], appOf: AppOfConnection): EventGroup[] => {
    const byConnection = new Map<string, EventGroup & {app: string; account: string}>()
    for (const automation of events) {
        const app = appOf(automation.connectionId)
        const key = app ? (automation.connectionId ?? "") : ""
        const group = byConnection.get(key)
        if (group) group.automations.push(automation)
        else
            byConnection.set(key, {
                key,
                label: app?.label ?? null,
                app: app?.integrationKey ?? "",
                account: app?.account ?? "",
                automations: [automation],
            })
    }
    const groups = [...byConnection.values()].sort(
        (a, b) => a.app.localeCompare(b.app) || a.account.localeCompare(b.account),
    )
    const accounts = new Map<string, number>()
    for (const {app} of groups) accounts.set(app, (accounts.get(app) ?? 0) + 1)
    if (![...accounts.values()].some((count) => count > 1))
        return [
            {key: "events", label: null, automations: groups.flatMap((group) => group.automations)},
        ]
    return groups.map(({key, label, app, account, automations}) => ({
        key: key || "events",
        label: label && account && (accounts.get(app) ?? 0) > 1 ? `${label} · ${account}` : label,
        automations,
    }))
}
