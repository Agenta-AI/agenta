// @vitest-environment jsdom
import {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {BuilderHero} from "@/features/builder-page/hero/BuilderHero"
import {HeroEngine, type HeroRenderer} from "@/features/builder-page/hero/heroEngine"
import {
    HERO_STATE_PARAMS,
    type HeroMotion,
    type HeroState,
} from "@/features/builder-page/hero/heroMotion"
import {parseCssColor} from "@/features/builder-page/hero/heroTheme"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

describe("hero inks", () => {
    it("parses the token formats of theme.generated.css", () => {
        expect(parseCssColor("#242424")).toEqual([36, 36, 36, 1])
        expect(parseCssColor("rgba(255, 255, 255, 0.85)")).toEqual([255, 255, 255, 0.85])
        expect(parseCssColor("rgb(20, 20, 20)")).toEqual([20, 20, 20, 1])
        // The built CSS is minified to these forms.
        expect(parseCssColor("#fff")).toEqual([255, 255, 255, 1])
        expect(parseCssColor("#ffffffd9")).toEqual([255, 255, 255, 217 / 255])
        expect(parseCssColor("#0008")).toEqual([0, 0, 0, 136 / 255])
        expect(parseCssColor("#fffff")).toBeNull()
        expect(parseCssColor("oklch(0.5 0.1 200)")).toBeNull()
    })
})

// The browser parts the engine reads, driven by the test.
interface Env {
    reduced: boolean
    reducedListeners: (() => void)[]
    frames: FrameRequestCallback[]
    io: {cb: IntersectionObserverCallback} | null
}

let env: Env

function fakeRenderer() {
    const draws: {state: HeroState; params: HeroMotion["params"]}[] = []
    const renderer: HeroRenderer = {
        draw: (m) => draws.push({state: m.state, params: {...m.params}}),
        dispose: vi.fn(),
    }
    return {renderer, draws}
}

function flushFrame(now: number) {
    const pending = env.frames
    env.frames = []
    pending.forEach((cb) => cb(now))
}

function setHidden(hidden: boolean) {
    Object.defineProperty(document, "hidden", {configurable: true, get: () => hidden})
    document.dispatchEvent(new Event("visibilitychange"))
}

beforeEach(() => {
    env = {reduced: false, reducedListeners: [], frames: [], io: null}
    vi.stubGlobal("matchMedia", (query: string) => ({
        get matches() {
            return query.includes("reduced-motion") && env.reduced
        },
        addEventListener: (_: string, fn: () => void) => env.reducedListeners.push(fn),
        removeEventListener: vi.fn(),
    }))
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
        env.frames.push(cb)
        return env.frames.length
    })
    vi.stubGlobal("cancelAnimationFrame", () => {
        env.frames = []
    })
    vi.stubGlobal(
        "IntersectionObserver",
        class {
            constructor(cb: IntersectionObserverCallback) {
                env.io = {cb}
            }
            observe = vi.fn()
            disconnect = vi.fn()
        },
    )
    setHidden(false)
})

afterEach(() => {
    vi.unstubAllGlobals()
})

function makeEngine(state: HeroState = "idle", renderer: HeroRenderer = fakeRenderer().renderer) {
    const onFallback = vi.fn()
    const canvas = document.body.appendChild(document.createElement("canvas"))
    const engine = new HeroEngine(canvas, {state, createRenderer: () => renderer, onFallback})
    return {engine, canvas, onFallback}
}

describe("hero engine", () => {
    it("animates while visible and pauses when the tab is hidden or the hero is off screen", () => {
        const {renderer, draws} = fakeRenderer()
        const {engine} = makeEngine("idle", renderer)
        expect(engine.running).toBe(true)
        flushFrame(1000)
        flushFrame(1016)
        expect(draws.length).toBeGreaterThanOrEqual(3)

        setHidden(true)
        expect(engine.running).toBe(false)
        const count = draws.length
        flushFrame(1032)
        expect(draws.length).toBe(count)

        setHidden(false)
        expect(engine.running).toBe(true)

        env.io?.cb(
            [{isIntersecting: false} as IntersectionObserverEntry],
            {} as IntersectionObserver,
        )
        expect(engine.running).toBe(false)
        env.io?.cb(
            [{isIntersecting: true} as IntersectionObserverEntry],
            {} as IntersectionObserver,
        )
        expect(engine.running).toBe(true)
        engine.destroy()
        expect(engine.running).toBe(false)
        expect(renderer.dispose).toHaveBeenCalled()
    })

    it("draws one still frame per state under reduced motion and never animates", () => {
        env.reduced = true
        const {renderer, draws} = fakeRenderer()
        const {engine} = makeEngine("idle", renderer)
        expect(engine.running).toBe(false)
        expect(env.frames).toHaveLength(0)
        expect(draws.at(-1)?.params).toEqual(HERO_STATE_PARAMS.idle)

        for (const s of ["typing", "thinking", "done"] as const) {
            const count = draws.length
            engine.setState(s)
            expect(draws.length).toBe(count + 1)
            // The still frame is the resting form of the state, not a frame in between.
            expect(draws.at(-1)).toEqual({state: s, params: HERO_STATE_PARAMS[s]})
        }
        engine.pulse()
        expect(engine.running).toBe(false)
        expect(env.frames).toHaveLength(0)
        engine.destroy()
    })

    it("stops and draws the still frame when reduced motion turns on", () => {
        const {renderer, draws} = fakeRenderer()
        const {engine} = makeEngine("thinking", renderer)
        expect(engine.running).toBe(true)
        env.reduced = true
        env.reducedListeners.forEach((fn) => fn())
        expect(engine.running).toBe(false)
        expect(draws.at(-1)?.params).toEqual(HERO_STATE_PARAMS.thinking)
        engine.destroy()
    })

    it("reads the inks again and redraws when the theme class changes", async () => {
        env.reduced = true
        const inks: number[][] = []
        const renderer: HeroRenderer = {draw: (_m, i) => inks.push(i.ink), dispose: vi.fn()}
        const {engine, canvas} = makeEngine("idle", renderer)
        expect(inks.at(-1)).toEqual([36, 36, 36])

        // jsdom does not inherit custom properties, so the tokens go on the canvas itself.
        canvas.style.setProperty("--colorBgContainer", "#141414")
        canvas.style.setProperty("--colorTextLightSolid", "#ffffff")
        document.documentElement.classList.add("dark")
        // MutationObserver callbacks run as a microtask.
        await Promise.resolve()
        expect(inks.at(-1)).toEqual([255, 255, 255])
        engine.destroy()
        document.documentElement.classList.remove("dark")
    })

    it("shows the fallback on a lost context and resumes when it is restored", () => {
        const {engine, canvas, onFallback} = makeEngine()
        expect(onFallback).toHaveBeenLastCalledWith(false)
        const lost = new Event("webglcontextlost", {cancelable: true})
        canvas.dispatchEvent(lost)
        expect(lost.defaultPrevented).toBe(true)
        expect(onFallback).toHaveBeenLastCalledWith(true)
        expect(engine.running).toBe(false)
        canvas.dispatchEvent(new Event("webglcontextrestored"))
        expect(onFallback).toHaveBeenLastCalledWith(false)
        expect(engine.running).toBe(true)
        engine.destroy()
    })
})

describe("BuilderHero", () => {
    let container: HTMLDivElement
    let root: Root

    beforeEach(() => {
        container = document.createElement("div")
        document.body.appendChild(container)
        root = createRoot(container)
    })

    afterEach(() => {
        act(() => root.unmount())
        container.remove()
    })

    it("shows the fallback when the browser has no WebGL", () => {
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
        act(() => root.render(<BuilderHero state="idle" />))
        const hero = container.querySelector("[data-hero-state]")
        expect(hero?.getAttribute("data-hero-state")).toBe("idle")
        expect(hero?.getAttribute("aria-hidden")).toBe("true")
        expect(container.querySelector("[data-hero-fallback]")).not.toBeNull()

        act(() => root.render(<BuilderHero state="thinking" />))
        expect(hero?.getAttribute("data-hero-state")).toBe("thinking")
    })
})
