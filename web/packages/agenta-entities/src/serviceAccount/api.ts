import {getServiceAccountsClient} from "@agenta/sdk/resources"
import {z} from "zod"

import {safeParseWithLogging} from "../shared/utils/zodSchema"

import type {ServiceAccount, ServiceAccountInput, ServiceAccountKey} from "./types"

const optionalText = z.string().nullish()

const serviceAccountSchema = z.object({
    id: z.string(),
    name: z.string(),
    description: optionalText,
    role: z.string(),
    key_count: z.number().optional().default(0),
    created_at: optionalText,
    updated_at: optionalText,
    created_by_id: optionalText,
    updated_by_id: optionalText,
})

const serviceAccountKeySchema = z.object({
    id: z.string(),
    prefix: z.string(),
    created_at: optionalText,
    expires_at: optionalText,
})

/** `project_id` is not on the generated request shapes, but the backend scopes on it. */
const scope = (projectId: string) => ({queryParams: {project_id: projectId}})

/** One account from a response; an answer that does not match the contract is an error. */
const account = (raw: unknown, context: string): ServiceAccount => {
    const value = safeParseWithLogging(serviceAccountSchema, raw, context)
    if (!value) throw new Error(`${context} answered an invalid service account`)
    return value
}

/** The project's service accounts, newest first. */
export const queryServiceAccounts = async (projectId: string): Promise<ServiceAccount[]> => {
    const data = await getServiceAccountsClient().queryServiceAccounts(scope(projectId))
    const accounts = safeParseWithLogging(
        z.array(serviceAccountSchema),
        data.service_accounts ?? [],
        "[queryServiceAccounts]",
    )
    if (!accounts) throw new Error("[queryServiceAccounts] answered invalid service accounts")
    return accounts
}

export const createServiceAccount = async (
    projectId: string,
    input: ServiceAccountInput,
): Promise<ServiceAccount> => {
    const data = await getServiceAccountsClient().createServiceAccount(
        {service_account: input},
        scope(projectId),
    )
    return account(data.service_account, "[createServiceAccount]")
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
    return account(data.service_account, "[editServiceAccount]")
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
    const keys = safeParseWithLogging(
        z.array(serviceAccountKeySchema),
        data.api_keys ?? [],
        "[listServiceAccountKeys]",
    )
    if (!keys) throw new Error("[listServiceAccountKeys] answered invalid keys")
    return keys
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
    if (!data.value) throw new Error("[createServiceAccountKey] answered no key")
    return data.value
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
