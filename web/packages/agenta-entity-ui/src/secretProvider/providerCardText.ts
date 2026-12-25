/**
 * The provider connection form's text in the active language. `@agenta/entities` keeps the rules;
 * this module gives them words. Read on every render, so the text follows the language.
 */
import {
    credentialSummary,
    probeFailureMessage,
    secretKindForProviderKind,
    SecretKind,
    type ProviderConnection,
} from "@agenta/entities/secret"
import {createT, formatLocale, formatRelativeTime} from "@agenta/i18n"
import providerConnectionCatalog from "@agenta/i18n/catalogs/entityUi.providerConnection"

const tNow = createT(providerConnectionCatalog)

const testedByKey = (kind: string) => secretKindForProviderKind(kind) === SecretKind.ProviderKey

/** What a manual model ID is added against: the API's list, or one endpoint's. */
export const manualModelPlaceholder = (kind: string): string =>
    testedByKey(kind)
        ? tNow("entityUi.providerConnection.addModelIdApi")
        : tNow("entityUi.providerConnection.addModelIdEndpoint")

/**
 * "just now" / "3 min ago" / "2 h ago": enough to judge whether the fetched list is stale.
 * English keeps these exact words; another language gets the same steps from
 * `Intl.RelativeTimeFormat` ("il y a 3 min", "3 分前").
 */
export const relativeFetchTime = (iso: string): string => {
    const english = formatLocale() === undefined
    const elapsed = Date.now() - new Date(iso).getTime()
    // A clock-skewed future timestamp reads as just now, not as a negative age.
    const minutes = Number.isFinite(elapsed) && elapsed > 0 ? Math.floor(elapsed / 60_000) : 0
    if (minutes < 1) return english ? "just now" : formatRelativeTime(0, "second")
    if (minutes < 60) return english ? `${minutes} min ago` : formatRelativeTime(-minutes, "minute")

    const hours = Math.floor(minutes / 60)
    if (hours < 24) return english ? `${hours} h ago` : formatRelativeTime(-hours, "hour")

    const days = Math.floor(hours / 24)
    return english ? `${days} d ago` : formatRelativeTime(-days, "day")
}

/** Why a Test gave no verdict: the connection is gone, the server's own words, or no answer. */
export const probeFailureText = (error: unknown, provider: string): string =>
    probeFailureMessage(error, {
        gone: tNow("entityUi.providerConnection.connectionGone"),
        unreachable: tNow("entityUi.providerConnection.couldNotReach", {provider}),
    })

/** The Credential summary: the masked key, the endpoint host, or "Key configured". */
export const credentialSummaryText = (connection: ProviderConnection): string =>
    credentialSummary(connection, tNow("entityUi.providerConnection.keyConfiguredLabel"))
