/**
 * The provider card's text: which sentence each state and each failure gets, and the fetch time in
 * the person's language.
 */
import {act, createElement} from "react"

import {activeLanguageAtom, type Language} from "@agenta/i18n"
import {languageAtom, useLanguageSync} from "@agenta/i18n/language"
import {getDefaultStore} from "jotai"
import {createRoot} from "react-dom/client"
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from "vitest"

import {probeFailureText, relativeFetchTime} from "../../src/secretProvider/providerCardText"
import {
    subscriptionAttemptErrorSentence,
    subscriptionSignInHint,
    subscriptionStatusLine,
} from "../../src/secretProvider/subscriptionText"

const store = getDefaultStore()

/** Switches the language the way the app does, and waits until its catalogs have loaded. */
const inLanguage = (language: Language) => {
    let previous: {chosen: Language; active: Language}
    beforeAll(async () => {
        previous = {chosen: store.get(languageAtom), active: store.get(activeLanguageAtom)}
        store.set(languageAtom, language)
        const Sync = () => {
            useLanguageSync()
            return null
        }
        const root = createRoot(document.createElement("div"))
        await act(async () => root.render(createElement(Sync)))
        await vi.waitFor(() => expect(store.get(activeLanguageAtom)).toBe(language))
        act(() => root.unmount())
    })
    afterAll(() => {
        store.set(languageAtom, previous.chosen)
        store.set(activeLanguageAtom, previous.active)
    })
}

const httpError = (status: number) => ({response: {status}})

describe("provider card text in English", () => {
    afterEach(() => vi.useRealTimers())

    it("steps up through minutes, hours and days", () => {
        vi.setSystemTime(new Date("2026-08-13T12:00:00Z"))
        expect(relativeFetchTime("2026-08-13T11:59:40Z")).toBe("just now")
        expect(relativeFetchTime("2026-08-13T11:58:00Z")).toBe("2 min ago")
        expect(relativeFetchTime("2026-08-13T09:00:00Z")).toBe("3 h ago")
        expect(relativeFetchTime("2026-08-11T12:00:00Z")).toBe("2 d ago")
        // A clock-skewed future timestamp is not a negative age.
        expect(relativeFetchTime("2026-08-13T12:05:00Z")).toBe("just now")
    })

    it("says why a Test gave no verdict", () => {
        expect(probeFailureText(httpError(404), "OpenAI")).toBe(
            "This connection no longer exists. Reload and try again.",
        )
        expect(probeFailureText(new Error("network down"), "OpenAI")).toBe(
            "Agenta could not reach OpenAI to test this credential.",
        )
    })

    it("names each subscription state and never shows the server's slug", () => {
        expect(subscriptionSignInHint()).toBe("Sign in needed")
        expect(subscriptionStatusLine({provider: "chatgpt", loginState: "ready"})).toBe("Connected")
        expect(subscriptionStatusLine({provider: "chatgpt", loginState: "pending_login"})).toBe(
            "Not signed in",
        )
        expect(subscriptionStatusLine({provider: "chatgpt", loginState: "needs_login"})).toBe(
            "Sign in needed",
        )
        expect(
            subscriptionStatusLine({
                provider: "chatgpt",
                loginState: "needs_login",
                loginError: "refresh_rejected",
            }),
        ).toBe("Sign in needed. The ChatGPT sign-in is no longer valid.")
        expect(
            subscriptionStatusLine({
                provider: "grok",
                loginState: "needs_login",
                loginError: "something_new",
            }),
        ).toBe("Sign in needed. The grok sign-in needs to be renewed.")
        expect(subscriptionStatusLine(null)).toBe("")
    })

    it("says what happened to a sign-in attempt", () => {
        expect(subscriptionAttemptErrorSentence("attempt not found; try again")).toBe(
            "Sign-in was lost. Sign in again.",
        )
        expect(subscriptionAttemptErrorSentence("invalid_login")).toBe(
            "ChatGPT returned a sign-in Agenta cannot use. Try again.",
        )
        expect(subscriptionAttemptErrorSentence("access_denied", "grok")).toBe(
            "The grok sign-in was declined.",
        )
        expect(subscriptionAttemptErrorSentence("expired_token")).toBe(
            "The sign-in code expired. Start again.",
        )
        expect(subscriptionAttemptErrorSentence(null)).toBe(
            "The sign-in did not complete. Try again.",
        )
    })
})

describe("provider card text in Japanese", () => {
    inLanguage("ja-JP")
    afterEach(() => vi.useRealTimers())

    it("gives the fetch time from Intl in the language", () => {
        vi.setSystemTime(new Date("2026-08-13T12:00:00Z"))
        expect(relativeFetchTime("2026-08-13T11:58:00Z")).toBe(
            new Intl.RelativeTimeFormat("ja-JP", {style: "short", numeric: "auto"}).format(
                -2,
                "minute",
            ),
        )
    })
})
