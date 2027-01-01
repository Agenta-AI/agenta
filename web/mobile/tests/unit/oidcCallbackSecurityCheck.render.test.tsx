// @vitest-environment jsdom
import {act, type ReactNode} from "react"

import {configureAuth} from "@agenta/auth"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const state = vi.hoisted(() => ({
    completeOidcSignIn: vi.fn(),
    setPendingTurnstileToken: vi.fn(),
    onSuccess: vi.fn(),
    capture: vi.fn(),
    router: {} as Record<string, unknown>,
}))

vi.mock("next/router", () => ({useRouter: () => state.router}))
vi.mock("next/link", () => ({
    default: ({href, children}: {href: string; children: ReactNode}) => (
        <a href={href}>{children}</a>
    ),
}))
vi.mock("@/lib/auth", () => ({
    claimOAuthCode: () => true,
    completeOidcSignIn: state.completeOidcSignIn,
    isTurnstileEnabled: () => true,
    setPendingTurnstileToken: state.setPendingTurnstileToken,
}))
vi.mock("@/features/auth/useAuthSuccess", () => ({useAuthSuccess: () => state.onSuccess}))
vi.mock("@/features/analytics/client", () => ({capture: state.capture}))
vi.mock("@/components/AgentaLogo", () => ({AgentaLogo: () => null}))

import {OidcCallbackScreen} from "@/features/auth/OidcCallbackScreen"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

interface RenderOptions {
    callback: (token: string) => void
    "error-callback": (code?: string | number) => void
}

let root: Root
let host: HTMLDivElement
let widgets: RenderOptions[]

const latest = () => widgets[widgets.length - 1]
const alertText = () => host.querySelector('[role="alert"]')?.textContent ?? null
const fireError = (code: string) => act(async () => latest()["error-callback"](code))

beforeEach(async () => {
    configureAuth({
        getEnv: (key) =>
            key === "NEXT_PUBLIC_CLOUDFLARE_TURNSTILE_SITE_KEY" ? "1x00000000000000000000AA" : "",
        getApiUrl: () => "https://api.test",
    })
    widgets = []
    vi.stubGlobal("turnstile", {
        render: (_container: HTMLElement, options: RenderOptions) => {
            widgets.push(options)
            return `widget-${widgets.length}`
        },
        remove: vi.fn(),
        reset: vi.fn(),
    })
    state.completeOidcSignIn.mockReset().mockResolvedValue({kind: "ok", createdNewUser: false})
    state.setPendingTurnstileToken.mockReset()
    state.onSuccess.mockReset().mockResolvedValue(undefined)
    state.capture.mockReset()
    state.router = {
        isReady: true,
        query: {code: "oauth-code", state: "s", provider: "google"},
        replace: vi.fn(),
    }
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => root.render(<OidcCallbackScreen />))
})

afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
})

describe("the security check on the OAuth callback page", () => {
    it("finishes the sign-in one time when the token comes after an error", async () => {
        await fireError("300030")

        expect(alertText()).toBeNull()
        expect(state.completeOidcSignIn).not.toHaveBeenCalled()

        await act(async () => latest().callback("token-1"))

        expect(state.setPendingTurnstileToken).toHaveBeenCalledWith("token-1")
        expect(state.completeOidcSignIn).toHaveBeenCalledTimes(1)
        expect(state.onSuccess).toHaveBeenCalledTimes(1)
        expect(alertText()).toBeNull()
    })

    it("shows the cause, records it, and finishes the sign-in after Try again", async () => {
        await fireError("600010")
        await fireError("600010")
        await fireError("600010")

        expect(alertText()).toContain("Error code: 600010")
        expect(state.capture).toHaveBeenCalledExactlyOnceWith("auth_security_check_failed", {
            surface: "oidc_callback",
            kind: "rejected",
            code: "600010",
        })
        expect(host.querySelector('a[href="/auth"]')?.textContent).toBe(
            "Sign in with an email code",
        )
        expect(state.completeOidcSignIn).not.toHaveBeenCalled()

        const button = [...host.querySelectorAll("button")].find(
            (candidate) => candidate.textContent === "Try again",
        )!
        await act(async () => button.click())
        await act(async () => latest().callback("token-2"))

        expect(widgets).toHaveLength(2)
        expect(state.setPendingTurnstileToken).toHaveBeenCalledWith("token-2")
        expect(state.completeOidcSignIn).toHaveBeenCalledTimes(1)
    })
})
