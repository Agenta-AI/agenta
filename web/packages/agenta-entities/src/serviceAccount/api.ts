import {getServiceAccountsClient} from "@agenta/sdk/resources"

import type {ServiceAccount, ServiceAccountInput, ServiceAccountKey} from "./types"

/** `project_id` is not on the generated request shapes, but the backend scopes on it. */
const scope = (projectId: string) => ({queryParams: {project_id: projectId}})

const account = (raw: unknown): ServiceAccount => {
    const value = raw as ServiceAccount
    return {...value, key_count: value.key_count ?? 0}
}

/** The project's service accounts, newest first. */
export const queryServiceAccounts = async (projectId: string): Promise<ServiceAccount[]> => {
    const data = await getServiceAccountsClient().queryServiceAccounts(scope(projectId))
    return (data.service_accounts ?? []).map(account)
}

export const createServiceAccount = async (
    projectId: string,
    input: ServiceAccountInput,
): Promise<ServiceAccount> => {
    const data = await getServiceAccountsClient().createServiceAccount(
        {service_account: input},
        scope(projectId),
    )
    return account(data.service_account)
}

/** A full replace: a missing description clears it. */
export const editServiceAccount = async (
    projectId: string,
    serviceAccountId: string,
    input: ServiceAccountInput,
): Promise<ServiceAccount> => {
    const data = await getServiceAccountsClient().editServiceAccount(
        {service_account_id: serviceAccountId, service_account: input},
        scope(projectId),
    )
    return account(data.service_account)
}

/** Deletes the account and every key of it. */
export const deleteServiceAccount = async (
    projectId: string,
    serviceAccountId: string,
): Promise<void> => {
    await getServiceAccountsClient().deleteServiceAccount(
        {service_account_id: serviceAccountId},
        scope(projectId),
    )
}

export const listServiceAccountKeys = async (
    projectId: string,
    serviceAccountId: string,
): Promise<ServiceAccountKey[]> => {
    const data = await getServiceAccountsClient().listServiceAccountKeys(
        {service_account_id: serviceAccountId},
        scope(projectId),
    )
    return (data.api_keys ?? []) as ServiceAccountKey[]
}

/** Returns the raw key: the only time its full value is available. */
export const createServiceAccountKey = async (
    projectId: string,
    serviceAccountId: string,
): Promise<string> => {
    const data = await getServiceAccountsClient().createServiceAccountKey(
        {service_account_id: serviceAccountId},
        scope(projectId),
    )
    return data.value ?? ""
}

export const deleteServiceAccountKey = async (
    projectId: string,
    serviceAccountId: string,
    keyId: string,
): Promise<void> => {
    await getServiceAccountsClient().deleteServiceAccountKey(
        {service_account_id: serviceAccountId, key_id: keyId},
        scope(projectId),
    )
}
