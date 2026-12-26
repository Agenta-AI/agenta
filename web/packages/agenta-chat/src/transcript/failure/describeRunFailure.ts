import {AGENT_NEEDS_SETUP_CODE, AGENT_NEEDS_SETUP_MESSAGE} from "@agenta/entities/workflow"
import {modelNeedsSetupMessage} from "@agenta/entity-ui/needs-setup"
import {createT} from "@agenta/i18n"
import chatMobileRunErrorCatalog from "@agenta/i18n/catalogs/chat.mobileRunError"
import {Key, Receipt, UserCircle, Wallet, type Icon} from "@phosphor-icons/react"

import {formatRunError} from "./formatRunError"
import {
    BUY_CREDITS_CODES,
    NOT_SENT_CODES,
    OWN_KEY_CODES,
    planLimitTitle,
    refusalTitle,
    RETRYABLE_CODES,
    STARTER_CREDIT_CODES,
    SUBSCRIPTION_LOGIN_CODES,
} from "./runFailureCodes"

const tNow = createT(chatMobileRunErrorCatalog)

/** Errors the model provider returned itself, worded by the runner or the gateway. */
const PROVIDER_ERROR_CODES = new Set(["provider_error", "upstream_error", "upstream_rejected"])

/** Where a way out leads: a surface over the chat, the provider's own site, or a page. */
export type RunRecoveryTarget =
    | {kind: "providers"; providerKind?: string}
    | {kind: "buy-credits"}
    | {kind: "plans"}
    | {kind: "external"; href: string}
    | {kind: "route"; onClick: () => void}

export interface RunRecovery {
    icon: Icon
    title: string
    description: string
    /** The verb on the card's button: "Buy credits". */
    cta: string
    target: RunRecoveryTarget
}

/** The ways out this reader can use here. */
export interface RunFailureWays {
    providers: boolean
    buyCredits: boolean
    plans: boolean
    /** The reader may change the project's keys. */
    editKeys: boolean
}

export interface RunFailureInput {
    text: string
    /** The runner's failure class, when the turn carried one. */
    code?: string
    /** The request never reached Agenta: retryable, and it has no code to match on. */
    transport?: boolean
    onRetry?: () => void
    /** The ways out this page can open in place; one it cannot open is not offered. */
    can: RunFailureWays
    /** Sign-in has no in-place surface yet, so it routes to the providers page. */
    onSignIn?: () => void
    /** The run wrote part of an answer first: the failure is one muted line under it. */
    afterAnswer?: boolean
}

export interface RunFailureView {
    /** The server's text, shaped as the agent's own message would read. */
    paragraphs: string[]
    /** The provider's own words, shown under our sentence. */
    quote: string | null
    /** The server's raw text, the timeline's last step; null when the message shows all of it. */
    detail: string | null
    /** Send the turn again, when the failure is one another attempt may get past. */
    onRetry?: () => void
    /** The ways out, at most two, drawn as cards between the message and the footer. */
    recoveries: RunRecovery[]
}

/** A failed run split across the turn: fold label and raw text, answer prose, one way out. */
export const describeRunFailure = ({
    text,
    code,
    transport,
    onRetry,
    can,
    onSignIn,
}: RunFailureInput): RunFailureView => {
    // The model needs setup: the server's exact fix when it names one, else the banner's words;
    // the banner above the composer is the way out.
    if (code === AGENT_NEEDS_SETUP_CODE) {
        const specific = text.trim() && text.trim() !== AGENT_NEEDS_SETUP_MESSAGE
        return {
            paragraphs: [specific ? text.trim() : modelNeedsSetupMessage()],
            quote: null,
            detail: text,
            recoveries: [],
        }
    }
    const title = refusalTitle(code)
    // Provider errors, plan limits and worded refusals are finished sentences: show them whole.
    const {paragraphs, quote, kind, provider, raw} = formatRunError(text, {
        whole: (!!code && PROVIDER_ERROR_CODES.has(code)) || !!title,
    })
    // An admission refusal never left the composer; replaying it would be refused again.
    const notSent = !!code && NOT_SENT_CODES.has(code)
    // Retry what a new attempt or the reader's own fix may clear; never a bare model refusal.
    const retry =
        !notSent &&
        !!onRetry &&
        (!!kind ||
            !!transport ||
            !!title ||
            (!!code &&
                (RETRYABLE_CODES.has(code) ||
                    OWN_KEY_CODES.has(code) ||
                    SUBSCRIPTION_LOGIN_CODES.has(code))))
    const has = (codes: Set<string>) => !!code && codes.has(code)

    const addKey: RunRecovery = {
        icon: Key,
        title: tNow("chat.mobileRunError.useOwnKey"),
        description: tNow("chat.mobileRunError.ownKeyDescription"),
        cta: tNow("chat.mobileRunError.addKey"),
        target: {kind: "providers"},
    }
    const buyCredits: RunRecovery = {
        icon: Wallet,
        title: tNow("chat.mobileRunError.topUpCredits"),
        description: tNow("chat.mobileRunError.creditPackDescription"),
        cta: tNow("chat.mobileRunError.buyCredits"),
        target: {kind: "buy-credits"},
    }
    const seePlans = (description: string): RunRecovery => ({
        icon: Receipt,
        title: tNow("chat.mobileRunError.comparePlans"),
        description,
        cta: tNow("chat.mobileRunError.seePlans"),
        target: {kind: "plans"},
    })

    // One way out, never a menu: the first that applies wins.
    const wayOut = (): RunRecovery | null => {
        if (onSignIn && has(SUBSCRIPTION_LOGIN_CODES)) {
            return {
                icon: UserCircle,
                title: tNow("chat.mobileRunError.reconnectSubscription"),
                description: tNow("chat.mobileRunError.signInAgain"),
                cta: tNow("chat.mobileRunError.openAiProviders"),
                target: {kind: "route", onClick: onSignIn},
            }
        }
        if (can.providers && has(OWN_KEY_CODES)) return addKey
        if (can.buyCredits && has(BUY_CREDITS_CODES)) return buyCredits
        if (can.plans && planLimitTitle(code))
            return seePlans(tNow("chat.mobileRunError.higherPlanRaises"))
        if (kind === "credits" && provider) {
            return {
                icon: Wallet,
                title: tNow("chat.mobileRunError.addCreditsOn", {provider: provider.name}),
                description: tNow("chat.mobileRunError.topUpThere"),
                cta: tNow("chat.mobileRunError.openProvider", {provider: provider.name}),
                target: {kind: "external", href: provider.billingUrl},
            }
        }
        if (can.providers && can.editKeys && (kind === "credits" || kind === "key")) {
            return {
                icon: Key,
                title: tNow("chat.mobileRunError.checkProviderKey"),
                description:
                    kind === "credits"
                        ? tNow("chat.mobileRunError.topUpAtProvider")
                        : tNow("chat.mobileRunError.replaceRejectedKey"),
                cta:
                    kind === "credits"
                        ? tNow("chat.mobileRunError.openProviders")
                        : tNow("chat.mobileRunError.updateKey"),
                target: {kind: "providers", providerKind: provider?.kind},
            }
        }
        return null
    }

    // A reader who cannot change the key is told who can.
    let shown =
        kind === "key" && !can.editKeys
            ? [paragraphs[0], tNow("chat.mobileRunError.askOwner")]
            : paragraphs
    let recoveries: RunRecovery[]
    if (has(STARTER_CREDIT_CODES)) {
        // Free credits used up: more credits or the reader's own key, in the platform's words.
        const credits = can.buyCredits
            ? buyCredits
            : can.plans
              ? seePlans(tNow("chat.mobileRunError.paidPlansInclude"))
              : null
        const key = can.providers ? addKey : null
        const remedy =
            credits && key
                ? tNow(
                      can.buyCredits
                          ? "chat.mobileRunError.buyMoreAndKey"
                          : "chat.mobileRunError.upgradeAndKey",
                  )
                : credits
                  ? tNow(
                        can.buyCredits
                            ? "chat.mobileRunError.buyMoreToContinue"
                            : "chat.mobileRunError.upgradeToContinue",
                    )
                  : paragraphs.slice(1).join(" ")
        const [lead = ""] = paragraphs[0].split(/(?<=[.!?])\s+/)
        shown = [lead, remedy].filter(Boolean)
        recoveries = [credits, key].filter((item) => item !== null)
    } else {
        const recovery = wayOut()
        recoveries = recovery ? [recovery] : []
    }

    return {
        paragraphs: shown,
        quote,
        detail: raw,
        onRetry: retry ? onRetry : undefined,
        recoveries,
    }
}
