import {projectIdAtom} from "@agenta/shared/state"
import {atom} from "jotai"
import {atomFamily} from "jotai-family"
import {atomWithQuery} from "jotai-tanstack-query"

import {listServiceAccountKeys, queryServiceAccounts} from "./api"
import type {ServiceAccount, ServiceAccountKey} from "./types"

export const serviceAccountsQueryKey = (projectId: string | null) =>
    ["service-accounts", projectId, "list"] as const

/** The open project's service accounts. Settings and the actor-name resolver share it. */
export const serviceAccountsQueryAtom = atomWithQuery<ServiceAccount[]>((get) => {
    const projectId = get(projectIdAtom)
    return {
        queryKey: serviceAccountsQueryKey(projectId),
        queryFn: () => queryServiceAccounts(projectId ?? ""),
        enabled: Boolean(projectId),
        staleTime: 60_000,
        refetchOnWindowFocus: false,
        retry: false,
    }
})

/** Account id to name. Empty while loading and when the reader may not list accounts. */
export const serviceAccountNamesAtom = atom<ReadonlyMap<string, string>>((get) => {
    const accounts = get(serviceAccountsQueryAtom).data ?? []
    return new Map(accounts.map((item) => [item.id, item.name]))
})

export const serviceAccountKeysQueryKey = (projectId: string | null, serviceAccountId: string) =>
    ["service-accounts", projectId, serviceAccountId, "keys"] as const

export const serviceAccountKeysQueryAtomFamily = atomFamily((serviceAccountId: string) =>
    atomWithQuery<ServiceAccountKey[]>((get) => {
        const projectId = get(projectIdAtom)
        return {
            queryKey: serviceAccountKeysQueryKey(projectId, serviceAccountId),
            queryFn: () => listServiceAccountKeys(projectId ?? "", serviceAccountId),
            enabled: Boolean(projectId && serviceAccountId),
            staleTime: 60_000,
            refetchOnWindowFocus: false,
            retry: false,
        }
    }),
)
