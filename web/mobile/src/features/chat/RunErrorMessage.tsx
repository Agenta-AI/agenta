import {
    type ActivityFailure,
    BUY_CREDITS_CODES,
    NOT_SENT_CODES,
    OWN_KEY_CODES,
    planLimitTitle,
    refusalTitle,
    RETRYABLE_CODES,
    STARTER_CREDIT_CODES,
    SUBSCRIPTION_LOGIN_CODES,
} from "@agenta/chat/components"
import {AGENT_NEEDS_SETUP_CODE, AGENT_NEEDS_SETUP_MESSAGE} from "@agenta/entities/workflow"
import {agentNeedsSetupTitle, modelNeedsSetupMessage} from "@agenta/entity-ui/needs-setup"
import {createT} from "@agenta/i18n"
import chatMobileRunErrorCatalog from "@agenta/i18n/catalogs/chat.mobileRunError"
import {Coins, CreditCard, Key, SignIn} from "@phosphor-icons/react"

import {proseClassName} from "./AssistantMarkdown"
import {formatRunError} from "./runError"
import type {RunErrorRecoveryAction} from "./RunErrorRecovery"

const tNow = createT(chatMobileRunErrorCatalog)

/** Errors the model provider returned itself, worded by the runner or the gateway. */
const PROVIDER_ERROR_CODES = new Set(["provider_error", "upstream_error", "upstream_rejected"])

export interface RunErrorInput {
    text: string
    /** The runner's failure class, when the turn carried one. */
    code?: string
    /** The request never reached Agenta: retryable, and it has no code to match on. */
    transport?: boolean
    onRetry?: () => void
    /** The ways out this page can open in place; one it cannot open is not offered. */
    can: {providers: boolean; buyCredits: boolean; plans: boolean}
    /** Sign-in has no in-place surface yet, so it routes to the providers page. */
    onSignIn?: () => void
}

export interface RunFailureView {
    /** The server's text, shaped as the agent's own message would read. */
    paragraphs: string[]
    /** The provider's own words, shown under our sentence. */
    quote: string | null
    /** The fold's header label and the server's raw text, its last step. */
    failure: ActivityFailure
    /** Send the turn again, when the failure is one another attempt may get past. */
    onRetry?: () => void
    /** The ways out, at most two, drawn as cards between the message and the footer. */
    recoveries: RunErrorRecoveryAction[]
}

/** A failed run split across the turn: fold label and raw text, answer prose, one way out. */
export const describeRunFailure = ({
    text,
    code,
    transport,
    onRetry,
    can,
    onSignIn,
}: RunErrorInput): RunFailureView => {
    // The model needs setup: the server's exact fix when it names one, else the banner's words;
    // the banner above the composer is the way out.
    if (code === AGENT_NEEDS_SETUP_CODE) {
        const specific = text.trim() && text.trim() !== AGENT_NEEDS_SETUP_MESSAGE
        return {
            paragraphs: [specific ? text.trim() : modelNeedsSetupMessage()],
            quote: null,
            failure: {label: agentNeedsSetupTitle(), detail: text},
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

    const addKey: RunErrorRecoveryAction = {
        icon: Key,
        title: tNow("chat.mobileRunError.useOwnKey"),
        description: tNow("chat.mobileRunError.ownKeyDescription"),
        cta: tNow("chat.mobileRunError.addKey"),
        target: {kind: "providers"},
    }
    const buyCredits: RunErrorRecoveryAction = {
        icon: Coins,
        title: tNow("chat.mobileRunError.topUpCredits"),
        description: tNow("chat.mobileRunError.creditPackDescription"),
        cta: tNow("chat.mobileRunError.buyCredits"),
        target: {kind: "buy-credits"},
    }
    const seePlans = (description: string): RunErrorRecoveryAction => ({
        icon: CreditCard,
        title: tNow("chat.mobileRunError.comparePlans"),
        description,
        cta: tNow("chat.mobileRunError.seePlans"),
        target: {kind: "plans"},
    })

    // One way out, never a menu: the first that applies wins.
    const wayOut = (): RunErrorRecoveryAction | null => {
        if (onSignIn && has(SUBSCRIPTION_LOGIN_CODES)) {
            return {
                icon: SignIn,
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
                icon: Coins,
                title: tNow("chat.mobileRunError.addCreditsOn", {provider: provider.name}),
                description: tNow("chat.mobileRunError.topUpThere"),
                cta: tNow("chat.mobileRunError.openProvider", {provider: provider.name}),
                target: {kind: "external", href: provider.billingUrl},
            }
        }
        if (can.providers && (kind === "credits" || kind === "key")) {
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

    let shown = paragraphs
    let recoveries: RunErrorRecoveryAction[]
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
        failure: {
            label:
                title ??
                (notSent
                    ? tNow("chat.mobileRunError.messageNotSent")
                    : tNow("chat.mobileRunError.runStopped")),
            detail: raw,
        },
        onRetry: retry ? onRetry : undefined,
        recoveries,
    }
}

/** The failure's message, in the answer's own type: plain paragraphs, never parsed as markdown. */
export const RunErrorMessage = ({
    paragraphs,
    quote,
}: {
    paragraphs: string[]
    quote: string | null
}) => {
    const [lead, ...rest] = paragraphs
    return (
        <div className={proseClassName}>
            <p>{lead}</p>
            {quote ? (
                // The provider's own words, set apart from ours.
                <p className="border-l-2 border-border pl-3 !text-muted-foreground">{quote}</p>
            ) : null}
            {rest.map((paragraph, i) => (
                <p key={i}>{paragraph}</p>
            ))}
        </div>
    )
}
