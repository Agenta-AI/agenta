/**
 * The API refuses a new account with this exact reason while sign-ups are paused
 * (`SIGNUPS_PAUSED_MESSAGE` in api/oss/src/core/auth/supertokens/overrides.py). The sign-in
 * screens match it to turn "Contact sales" into a link.
 */
export const SIGNUPS_PAUSED_MESSAGE =
    "We're experiencing heavy traffic and have paused new signups. Contact sales to get access."

export const CONTACT_SALES_URL = "https://cal.com/mahmoud-mabrouk-ogzgey/demo?duration=30"

const LINK_TEXT = "Contact sales"

/** The parts of the paused message around its link, or null for any other message. */
export function splitContactSalesLink(
    message: string | undefined,
): {before: string; linkText: string; after: string} | null {
    if (message !== SIGNUPS_PAUSED_MESSAGE) return null
    const index = message.indexOf(LINK_TEXT)
    return {
        before: message.slice(0, index),
        linkText: LINK_TEXT,
        after: message.slice(index + LINK_TEXT.length),
    }
}
