/**
 * The turn-level account of a run that failed: the glyph, "The agent run failed", and the reason.
 *
 * Shared by both apps. It was written twice, as the desktop's `RunErrorBody` and the mobile app's
 * private `RunErrorCallout`, which were a reimplementation of each other rather than a copy: the
 * clamp threshold, the toggle wording and the retry rule each existed in two places, and only the
 * desktop one had a test. This is the one implementation of all three.
 *
 * An everyday reason shows in full; a big one (a stacktrace) clamps behind a "Show more" that
 * opens a scrollable block, so it cannot drown the chat.
 *
 * The two recovery escapes are props rather than wiring, because the destination is not shared:
 * the desktop app opens its provider drawer and the mobile app routes to Settings -> LLM providers,
 * which renders the same page. Still props, and still omitted rather than faked where a host has
 * nowhere to send the reader, because a button that opens nothing is worse than no button.
 */
import {AGENT_NEEDS_SETUP_CODE} from "@agenta/entities/workflow"
import {agentNeedsSetupTitle} from "@agenta/entity-ui/needs-setup"
import {createT, useT} from "@agenta/i18n"
import chatRunFailureCalloutCatalog from "@agenta/i18n/catalogs/chat.runFailureCallout"
import {Button} from "@agenta/ui/ui"
import {WarningCircle} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import {SESSION_ADMISSION_REJECTED_CODE, SESSION_TURN_IN_USE_CODE} from "../model/error"
import {expandedValueAtomFamily, setExpandedAtom} from "../state/expandState"

/** Failure classes the reader can clear themselves by adding their own provider key. */
export const STARTER_CREDIT_CODES = new Set([
    "starter_credits_exhausted",
    "starter_credits_program_paused",
])

/**
 * Failure classes the reader clears with a model on their own provider key: the starter credits,
 * and the included models being off for the organization.
 */
export const OWN_KEY_CODES = new Set([...STARTER_CREDIT_CODES, "builtin_models_not_enabled"])

/**
 * Failure classes cleared on the AI providers page, not by a key: the subscription's stored sign-in
 * or token was refused, and the message above the button names the fix there.
 */
export const SUBSCRIPTION_LOGIN_CODES = new Set(["subscription_login_required"])

/** Transient failure classes where the honest advice is simply to run the turn again. */
export const RETRYABLE_CODES = new Set([
    "continuation_resumed",
    "credential_delivery_failed",
    // The harness did not answer while the run opened its session; nothing ran.
    "harness_init_timeout",
    "starter_credits_unavailable",
    "rate_limited",
    // The run never produced an outcome of its own and was closed for it — by the runner when
    // a turn would not unwind, or by the platform's execution watchdog when the runner itself
    // was gone. Nothing is wrong with the request, so sending it again is the whole fix.
    "execution_lost",
    // The runner ended a turn that made no progress for its idle limit, or never started
    // responding; its sentence asks the reader to send the message again.
    "run_idle_time_limit",
    "run_first_response_time_limit",
    // Another session refreshed the subscription sign-in while this turn was using the old one.
    // The newer sign-in is already stored, so the next attempt uses it.
    "subscription_login_refreshed",
    // The model failed in a way another attempt may get past.
    "upstream_error",
])

/**
 * Plan limits, by the code the platform puts on the turn, with the title the chat shows over the
 * platform's own sentence. The sentence already names the limit, the plan's number, what happened
 * to the work and what to do next, so it is shown whole; the host adds a way to the plans.
 */
const tNow = createT(chatRunFailureCalloutCatalog)

// Getters, so each title is read in the language active when it is shown.
export const PLAN_LIMIT_TITLES: Record<string, string> = {
    get wallet_balance_exhausted() {
        return tNow("chat.runFailureCallout.outOfCredits")
    },
    get concurrent_turns_limit() {
        return tNow("chat.runFailureCallout.tooManyTasks")
    },
    get turn_time_limit_reached() {
        return tNow("chat.runFailureCallout.taskTookTooLong")
    },
}

/**
 * Plan limits a paid plan clears by buying a credit pack. The host offers "Buy credits" for these
 * only where the organization can buy one; the free plan keeps the way to the plans.
 */
export const BUY_CREDITS_CODES = new Set(["wallet_balance_exhausted"])

export const planLimitTitle = (code?: string | null): string | null =>
    (code && PLAN_LIMIT_TITLES[code]) || null

/**
 * Refusals that are not plan limits but still arrive as the platform's finished sentence, by code,
 * with the title shown over it.
 */
export const REFUSAL_TITLES: Record<string, string> = {
    get builtin_models_not_enabled() {
        return tNow("chat.runFailureCallout.modelUnavailable")
    },
    get [AGENT_NEEDS_SETUP_CODE]() {
        return agentNeedsSetupTitle()
    },
}

/** The title over a failure the platform worded itself, or `null` for an ordinary failure. */
export const refusalTitle = (code?: string | null): string | null =>
    planLimitTitle(code) ?? ((code && REFUSAL_TITLES[code]) || null)

/** An admission refusal means the message was not sent, not that an agent run failed. */
export const NOT_SENT_CODES = new Set([SESSION_TURN_IN_USE_CODE, SESSION_ADMISSION_REJECTED_CODE])

/** The ONE rule driving both the clamp and the toggle — they can't disagree and hide text (#5350). */
export const isBigError = (text: string) => text.length > 240 || text.split("\n").length > 4

export interface RunFailureCalloutProps {
    text: string
    /** Keys the expanded state, so an opened stacktrace survives its turn scrolling out and back. */
    stateKey: string
    /** The runner's failure class, when the turn carried one (`data-agent-error`'s `code`). */
    code?: string
    /** The request never reached Agenta — retryable, and it has no code to match on. */
    transport?: boolean
    /** Re-run the failed turn; offered for transport failures and the classes in RETRYABLE_CODES. */
    onRetry?: () => void
    /** Where the reader adds their own provider key; offered for the starter-credit classes. */
    onAddKey?: () => void
    /** Where the reader signs in again; offered for the dead-subscription classes. */
    onSignIn?: () => void
    /** Where the reader sees the plans; offered for the plan-limit classes. */
    onOpenBilling?: () => void
    /** Where the reader buys a credit pack; offered for BUY_CREDITS_CODES. */
    onBuyCredits?: () => void
}

export const RunFailureCallout = ({
    text,
    stateKey,
    code,
    transport,
    onRetry,
    onAddKey,
    onSignIn,
    onOpenBilling,
    onBuyCredits,
}: RunFailureCalloutProps) => {
    const t = useT(chatRunFailureCalloutCatalog)
    const stored = useAtomValue(expandedValueAtomFamily(stateKey))
    const setExpanded = useSetAtom(setExpandedAtom)
    const expanded = stored ?? false
    const big = isBigError(text)
    const offerOwnKey = !!onAddKey && !!code && OWN_KEY_CODES.has(code)
    const offerSignIn = !!onSignIn && !!code && SUBSCRIPTION_LOGIN_CODES.has(code)
    const notSent = !!code && NOT_SENT_CODES.has(code)
    const limitTitle = planLimitTitle(code)
    const title = refusalTitle(code)
    const offerBuyCredits = !!onBuyCredits && !!code && BUY_CREDITS_CODES.has(code)
    const offerRetry =
        !notSent && !!onRetry && (!!transport || (!!code && RETRYABLE_CODES.has(code)))

    return (
        <div className="flex items-start gap-2 rounded-lg bg-destructive/10 px-4 py-3">
            <WarningCircle aria-hidden size={16} className="mt-px shrink-0 text-destructive" />
            <div className="flex min-w-0 flex-col items-start gap-0.5">
                <span className="text-label text-destructive">
                    {title ??
                        (notSent
                            ? t("chat.runFailureCallout.messageNotSent")
                            : t("chat.runFailureCallout.runFailed"))}
                </span>
                {big && expanded ? (
                    <pre className="m-0 max-h-60 w-full overflow-auto whitespace-pre-wrap break-words bg-transparent p-0 font-mono text-code !text-destructive">
                        {text}
                    </pre>
                ) : (
                    <span
                        className={`whitespace-pre-wrap break-words text-meta text-destructive ${
                            big ? "line-clamp-3" : ""
                        }`}
                        title={big ? text : undefined}
                    >
                        {text}
                    </span>
                )}
                {big && (
                    <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => setExpanded({key: stateKey, value: !expanded})}
                        aria-expanded={expanded}
                        className="-ml-1 px-1 font-medium text-destructive"
                    >
                        {expanded
                            ? t("chat.runFailureCallout.showLess")
                            : t("chat.runFailureCallout.showMore")}
                    </Button>
                )}
                {offerOwnKey && (
                    <Button size="compact" variant="outline" className="mt-1" onClick={onAddKey}>
                        {t("chat.runFailureCallout.addYourKey")}
                    </Button>
                )}
                {offerSignIn && (
                    <Button size="compact" variant="outline" className="mt-1" onClick={onSignIn}>
                        {t("chat.runFailureCallout.openAiProviders")}
                    </Button>
                )}
                {offerBuyCredits && (
                    <Button
                        size="compact"
                        variant="outline"
                        className="mt-1"
                        onClick={onBuyCredits}
                    >
                        {t("chat.runFailureCallout.buyCredits")}
                    </Button>
                )}
                {limitTitle && onOpenBilling && (
                    <Button
                        size="compact"
                        variant="outline"
                        className="mt-1"
                        onClick={onOpenBilling}
                    >
                        {t("chat.runFailureCallout.plansAndBilling")}
                    </Button>
                )}
                {offerRetry && (
                    <Button size="compact" variant="outline" className="mt-1" onClick={onRetry}>
                        {t("chat.runFailureCallout.tryAgain")}
                    </Button>
                )}
            </div>
        </div>
    )
}

export default RunFailureCallout
