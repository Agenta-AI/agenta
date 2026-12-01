import type {ReactNode} from "react"

import {serviceAccountsQueryAtom, type ServiceAccount} from "@agenta/entities/serviceAccount"
import type {SettingsTabKey} from "@agenta/settings"
import {ServiceAccountIcon} from "@agenta/settings-ui"
import {atom, useAtomValue} from "jotai"

import type {PageBack} from "../page-layout/PageBackControl"

import {useOpenServiceAccount, useOpenServiceAccountId} from "./serviceAccountRoute"

/** Stands in for the list off the account page, so other tabs do not fetch it. */
const noAccountsAtom = atom<{data?: ServiceAccount[]}>({})

export interface ServiceAccountHeader {
    name: string
    back: PageBack
    title: ReactNode
    description: ReactNode
}

/** On an open service account, the page's top names it, with Back to the list. */
export const useServiceAccountHeader = (
    active: SettingsTabKey,
    backLabel: string,
): ServiceAccountHeader | null => {
    const accountId = useOpenServiceAccountId()
    const open = useOpenServiceAccount()
    const enabled = active === "serviceAccounts" && Boolean(accountId)
    const accounts = useAtomValue(enabled ? serviceAccountsQueryAtom : noAccountsAtom).data
    if (!enabled) return null
    const account = accounts?.find((item) => item.id === accountId)
    const name = account?.name ?? ""
    return {
        name,
        back: {label: backLabel, onBack: () => open("")},
        title: (
            <div className="flex min-w-0 items-center gap-2.5">
                <ServiceAccountIcon />
                <h1 className="m-0 min-w-0 truncate text-heading text-foreground" title={name}>
                    {name}
                </h1>
            </div>
        ),
        description: account?.description ? (
            <p className="m-0 mt-1 text-body text-muted-foreground">{account.description}</p>
        ) : null,
    }
}
