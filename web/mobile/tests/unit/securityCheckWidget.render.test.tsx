// @vitest-environment jsdom
import {act, createRef} from "react"

import {
    configureAuth,
    SECURITY_CHECK_RETRY_WINDOW_MS,
    SECURITY_CHECK_SCRIPT_RETRY_MS,
} from "@agenta/auth"
import {TurnstileWidget, type TurnstileWidgetHandle} from "@agenta/auth-ui"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

interface RenderOptions {
    callback: (token: string) => void
    "error-callback": (code?: string | number) => void
    "expired-callback": () => void
    "timeout-callback": () => void
    "before-interactive-callback": () => void
}

/** What the Cloudflare script gives the page, with the callbacks of each rendered widget. */
const fakeTurnstile = () => {
    const widgets: RenderOptions[] = []
    return {
        widgets,
        latest: () => widgets[widgets.length - 1],
        render: vi.fn((_container: HTMLElement, options: RenderOptions) => {
            widgets.push(options)
            return `widget-${widgets.length}`
        }),
        remove: vi.fn(),
        reset: vi.fn(),
    }
}

let root: Root
let host: HTMLDivElement
let turnstile: ReturnType<typeof fakeTurnstile>
const onTokenChange = vi.fn()
const onFailure = vi.fn()

const handle = createRef<TurnstileWidgetHandle>()

const mount = () =>
    act(async () =>
        root.render(
            <TurnstileWidget
                ref={handle}
                onTokenChange={onTokenChange}
                onFailure={onFailure}
                showProgress
                failureAction={<a href="/auth">other way</a>}
            />,
        ),
    )

const alertText = () => host.querySelector('[role="alert"]')?.textContent ?? null
const tryAgain = () =>
    [...host.querySelectorAll("button")].find((button) => button.textContent === "Try again")
const fireError = (code: string) => act(async () => turnstile.latest()["error-callback"](code))
const tokens = () => onTokenChange.mock.calls.map(([token]) => token).filter(Boolean)

beforeEach(() => {
    vi.useFakeTimers()
    configureAuth({
        getEnv: (key) =>
            key === "NEXT_PUBLIC_CLOUDFLARE_TURNSTILE_SITE_KEY" ? "1x00000000000000000000AA" : "",
        getApiUrl: () => "https://api.test",
    })
    turnstile = fakeTurnstile()
    vi.stubGlobal("turnstile", turnstile)
    onTokenChange.mockReset()
    onFailure.mockReset()
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
})

afterEach(() => {
    act(() => root.unmount())
    host.remove()
    document.getElementById("agenta-turnstile-script")?.remove()
    vi.unstubAllGlobals()
    vi.useRealTimers()
})

describe("the security check widget", () => {
    it("stays after an error, and a later try gives the token", async () => {
        await mount()
        await fireError("300030")

        expect(turnstile.remove).not.toHaveBeenCalled()
        expect(alertText()).toBeNull()
        expect(onFailure).not.toHaveBeenCalled()
        expect(host.querySelector('[role="status"]')?.textContent).toContain("trying again")

        await act(async () => turnstile.latest().callback("token-1"))

        expect(tokens()).toEqual(["token-1"])
        expect(alertText()).toBeNull()
        expect(host.querySelector('[role="status"]')).toBeNull()
    })

    it("fails after three errors, shows the code and offers another way", async () => {
        await mount()
        await fireError("600010")
        await fireError("600010")
        await fireError("600010")

        expect(alertText()).toContain("We could not confirm that a person uses this browser")
        expect(alertText()).toContain("Error code: 600010")
        expect(onFailure).toHaveBeenCalledExactlyOnceWith({kind: "rejected", code: "600010"})
        expect(turnstile.remove).toHaveBeenCalledExactlyOnceWith("widget-1")
        expect(tryAgain()).toBeDefined()
        expect(host.querySelector('a[href="/auth"]')).not.toBeNull()
    })

    it("takes no token from a widget that already failed", async () => {
        await mount()
        const failed = turnstile.latest()
        await fireError("200100")
        expect(alertText()).toContain("date or time")

        await act(async () => failed.callback("late-token"))
        await act(async () => failed["error-callback"]("600010"))

        expect(tokens()).toEqual([])
        expect(onFailure).toHaveBeenCalledTimes(1)
        expect(alertText()).toContain("date or time")
    })

    it("starts one new widget when Try again is pressed two times", async () => {
        await mount()
        await fireError("110200")
        const button = tryAgain()!

        await act(async () => {
            button.click()
            button.click()
        })

        expect(turnstile.render).toHaveBeenCalledTimes(2)
        expect(alertText()).toBeNull()

        await act(async () => turnstile.latest().callback("token-2"))
        expect(tokens()).toEqual(["token-2"])
    })

    it("gives the tries a time limit that starts at the first error", async () => {
        await mount()
        await fireError("300030")
        await act(async () => vi.advanceTimersByTime(SECURITY_CHECK_RETRY_WINDOW_MS - 1))
        expect(alertText()).toBeNull()

        await act(async () => vi.advanceTimersByTime(1))
        expect(alertText()).toContain("Error code: 300030")
    })

    it("does not count the errors of an earlier token against a later one", async () => {
        await mount()
        await fireError("300030")
        await fireError("300030")
        await act(async () => turnstile.latest().callback("token-1"))
        await act(async () => vi.advanceTimersByTime(SECURITY_CHECK_RETRY_WINDOW_MS))
        await fireError("300030")

        expect(alertText()).toBeNull()
    })

    it("drops an expired token without a failure text", async () => {
        await mount()
        await act(async () => turnstile.latest().callback("token-1"))
        await act(async () => turnstile.latest()["expired-callback"]())

        expect(onTokenChange).toHaveBeenLastCalledWith(null)
        expect(alertText()).toBeNull()
        expect(turnstile.remove).not.toHaveBeenCalled()
    })

    it("says that the check waited too long when the challenge is not answered", async () => {
        await mount()
        await act(async () => turnstile.latest()["timeout-callback"]())

        expect(alertText()).toContain("waited too long")
        expect(onFailure).toHaveBeenCalledExactlyOnceWith({kind: "timeout", code: null})
    })

    it("loads the script one more time before it says that the check did not load", async () => {
        vi.unstubAllGlobals()
        await mount()
        const failScript = () =>
            act(async () => {
                document
                    .getElementById("agenta-turnstile-script")!
                    .dispatchEvent(new Event("error"))
            })

        await failScript()
        expect(alertText()).toBeNull()

        await act(async () => vi.advanceTimersByTime(SECURITY_CHECK_SCRIPT_RETRY_MS))
        await failScript()

        expect(alertText()).toContain("did not load")
        expect(onFailure).toHaveBeenCalledExactlyOnceWith({kind: "notLoaded", code: null})
    })

    it("says that the check did not load when the script gives the page nothing", async () => {
        vi.unstubAllGlobals()
        await mount()
        await act(async () => {
            document.getElementById("agenta-turnstile-script")!.dispatchEvent(new Event("load"))
        })

        expect(alertText()).toContain("did not load")
        expect(onFailure).toHaveBeenCalledExactlyOnceWith({kind: "notLoaded", code: null})
    })

    it("leaves no widget behind when the check fails inside its render", async () => {
        turnstile.render.mockImplementationOnce((_container, options) => {
            options["error-callback"]("200100")
            return "widget-dead"
        })
        await mount()

        expect(alertText()).toContain("date or time")
        expect(turnstile.remove).toHaveBeenCalledExactlyOnceWith("widget-dead")
        await expect(handle.current!.refreshToken()).resolves.toBeNull()
    })

    it("drops the token of a form when an error follows it", async () => {
        await mount()
        await act(async () => turnstile.latest().callback("token-1"))
        await fireError("300030")

        expect(onTokenChange).toHaveBeenLastCalledWith(null)
    })

    it("keeps a requested new token pending through one error", async () => {
        await mount()
        await act(async () => turnstile.latest().callback("token-1"))
        const next = handle.current!.refreshToken()
        await fireError("300030")
        await act(async () => turnstile.latest().callback("token-2"))

        await expect(next).resolves.toBe("token-2")
        expect(turnstile.reset).toHaveBeenCalledExactlyOnceWith("widget-1")
    })

    it("ends a requested new token with an error when the check fails", async () => {
        await mount()
        const next = handle.current!.refreshToken()
        next.catch(() => undefined)
        await fireError("200100")

        await expect(next).rejects.toThrow()
        await expect(handle.current!.refreshToken()).resolves.toBeNull()
    })

    it("does not end the check while the person answers a challenge", async () => {
        await mount()
        await fireError("300030")
        await act(async () => turnstile.latest()["before-interactive-callback"]())
        await act(async () => vi.advanceTimersByTime(SECURITY_CHECK_RETRY_WINDOW_MS * 2))
        expect(alertText()).toBeNull()

        await act(async () => turnstile.latest().callback("token-1"))
        expect(tokens()).toEqual(["token-1"])
    })
})
