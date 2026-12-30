/**
 * The outcome of one sharing write, as the sharing components read it. The host maps the API
 * error to it (`sharingWriteResultFromError`), so the components never parse an HTTP error.
 */
import type {DisclosedConnection, ShareDisclosure} from "@agenta/entities/sharing"

export type SharingWriteResult =
    | "ok"
    | "conflict"
    | "invalid_grantee"
    | "owner_active"
    | "not_shareable"
    | "failed"

const CODE_RESULTS: Record<string, SharingWriteResult> = {
    sharing_conflict: "conflict",
    invalid_grantee: "invalid_grantee",
    invalid_transfer_target: "invalid_grantee",
    owner_active: "owner_active",
    session_not_shareable: "not_shareable",
}

/** Reads the `detail.code` of a Fern `AgentaApiError` body; anything else is "failed". */
export const sharingWriteResultFromError = (error: unknown): SharingWriteResult => {
    const body = (error as {body?: unknown} | null)?.body
    const detail = (body as {detail?: unknown} | null | undefined)?.detail
    const code = (detail as {code?: unknown} | null | undefined)?.code
    return (typeof code === "string" && CODE_RESULTS[code]) || "failed"
}

/**
 * Title-cases the connection's integration slug (`gmail` → "Gmail"): the integration is what the
 * reader knows, the provider is the gateway behind it (`composio`). Hosts pass the catalog's
 * display name instead; this is the fallback for an integration the catalog does not list.
 */
export const defaultProviderLabel = (connection: DisclosedConnection): string =>
    (connection.integration || connection.provider)
        .split(/[-_\s]+/)
        .filter(Boolean)
        .map((word, index) => (index === 0 ? word[0].toUpperCase() + word.slice(1) : word))
        .join(" ")

const distinctNames = (
    connections: readonly DisclosedConnection[],
    providerLabel: (connection: DisclosedConnection) => string,
): string[] => {
    const names: string[] = []
    for (const connection of connections) {
        const name = providerLabel(connection)
        if (name && !names.includes(name)) names.push(name)
    }
    return names
}

const isPersonal = (connection: DisclosedConnection) => connection.account_source === "user"

/** The distinct display names of the agent's own accounts in a disclosure, in their first order. */
export const disclosureAccountNames = (
    disclosure: ShareDisclosure | null | undefined,
    providerLabel: (connection: DisclosedConnection) => string = defaultProviderLabel,
): string[] =>
    distinctNames(
        (disclosure?.connections ?? []).filter((connection) => !isPersonal(connection)),
        providerLabel,
    )

/** An app that uses each person's own account. */
export interface PersonalAccountApp {
    name: string
    /** The key of the app in the tool catalog, for its logo. */
    integration: string
}

/** The apps that use each person's own account, once per name. */
export const disclosurePersonalAccounts = (
    disclosure: ShareDisclosure | null | undefined,
    providerLabel: (connection: DisclosedConnection) => string = defaultProviderLabel,
): PersonalAccountApp[] => {
    const personal = (disclosure?.connections ?? []).filter(isPersonal)
    return distinctNames(personal, providerLabel).map((name) => ({
        name,
        integration:
            personal.find((connection) => providerLabel(connection) === name)?.integration ?? "",
    }))
}
