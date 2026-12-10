import type {ModelCatalogEntry} from "@agenta/entities/workflow"
import {createT} from "@agenta/i18n"
import modelTaglineCatalog from "@agenta/i18n/catalogs/entityUi.modelTagline"

const t = createT(modelTaglineCatalog)

// Price tiers by output price per million tokens, in the curated taglines' style.
const LOW_PRICE_MAX = 2
const MID_PRICE_MAX = 15
const LONG_CONTEXT_MIN = 500_000
// Billed by the user's own subscription, so a listed token price would mislead.
const SUBSCRIPTION_PROVIDERS = new Set(["openai-codex"])

/** The price tier, or null where the listed price says nothing about what the user pays. */
function priceWord(entry: ModelCatalogEntry): string | null {
    const out = entry.pricing?.output_per_mtok
    if (out == null || SUBSCRIPTION_PROVIDERS.has(entry.provider)) return null
    // A ":free" id is a free tier; any other zero is a router whose price depends on the pick.
    if (out === 0) return entry.id.endsWith(":free") ? t("entityUi.modelTagline.free") : null
    if (out < LOW_PRICE_MAX) return t("entityUi.modelTagline.lowPrice")
    return out <= MID_PRICE_MAX
        ? t("entityUi.modelTagline.midPrice")
        : t("entityUi.modelTagline.premiumPrice")
}

/** A short line for a model no human tagged, from its sourced facts, in the user's language. */
export function taglineFromFacts(entry: ModelCatalogEntry): string {
    const strength =
        (entry.context_window ?? 0) >= LONG_CONTEXT_MIN
            ? t("entityUi.modelTagline.longDocuments")
            : entry.modalities?.includes("image")
              ? t("entityUi.modelTagline.readsImages")
              : entry.reasoning
                ? t("entityUi.modelTagline.carefulReasoning")
                : t("entityUi.modelTagline.everydayText")
    const price = priceWord(entry)
    return price ? t("entityUi.modelTagline.withPrice", {strength, price}) : strength
}
