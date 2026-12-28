import {AGENT_NEEDS_SETUP_CODE} from "@agenta/entities/workflow"
import {agentNeedsSetupTitle} from "@agenta/entity-ui/needs-setup"
import {createT} from "@agenta/i18n"
import chatRunFailureCalloutCatalog from "@agenta/i18n/catalogs/chat.runFailureCallout"

import {SESSION_ADMISSION_REJECTED_CODE, SESSION_TURN_IN_USE_CODE} from "../../model/error"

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

const tNow = createT(chatRunFailureCalloutCatalog)

/**
 * Plan limits, by the code the platform puts on the turn, with the title the chat shows over the
 * platform's own sentence. The sentence already names the limit, the plan's number, what happened
 * to the work and what to do next, so it is shown whole; the host adds a way to the plans.
 * Getters, so each title is read in the language active when it is shown.
 */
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
