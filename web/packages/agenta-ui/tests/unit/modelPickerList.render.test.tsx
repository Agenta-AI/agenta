// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import ModelPickerList from "../../src/patterns/select-llm-provider/ModelPickerList"
import type {ProviderGroup} from "../../src/patterns/select-llm-provider/types"

afterEach(cleanup)

const option = (value: string, label: string, key = value) => ({value, label, key})

const signIn = vi.fn()
const groups: ProviderGroup[] = [
    {
        key: "builtin:agenta",
        label: "Agenta",
        tag: "Built-in",
        iconKey: "agenta",
        options: [option("google/gemini-3.8-flash", "Gemini 3.8 Flash")],
        sections: [
            {
                key: "pi_core",
                label: "Pi",
                iconKey: "pi_core",
                options: [option("google/gemini-3.8-flash", "Gemini 3.8 Flash")],
            },
        ],
    },
    {
        key: "anthropic-1",
        label: "Anthropic",
        tag: "Organization",
        options: [option("claude-sonnet-5-5", "Claude Sonnet 5.5", "a:sonnet")],
        sections: [
            {
                key: "claude",
                label: "Claude Code",
                options: [option("claude-sonnet-5-5", "Claude Sonnet 5.5", "a:sonnet")],
            },
        ],
    },
    {
        key: "claude-sub",
        label: "Claude subscription",
        tag: "Subscription",
        disabled: true,
        action: {label: "Sign in", onSelect: signIn},
        options: [],
    },
]

const renderList = (props: Partial<Parameters<typeof ModelPickerList>[0]> = {}) => {
    const onChange = vi.fn()
    const onManage = vi.fn()
    render(
        <ModelPickerList
            state={{kind: "ready", groups}}
            onChange={onChange}
            selectedKey="a:sonnet"
            onManageProviders={onManage}
            {...props}
        />,
    )
    return {onChange, onManage}
}

describe("ModelPickerList", () => {
    it("shows each group with its tag, and each model by its name only", () => {
        renderList()
        expect(screen.getByText("Agenta")).toBeTruthy()
        expect(screen.getByText("Built-in")).toBeTruthy()
        expect(screen.queryByText("claude-sonnet-5-5")).toBeNull()
        const picked = screen.getByRole("button", {pressed: true})
        expect(picked.textContent).toContain("Claude Sonnet 5.5")
    })

    it("a pick reports the value and its option", () => {
        const {onChange} = renderList()
        fireEvent.click(screen.getByText("Gemini 3.8 Flash"))
        expect(onChange).toHaveBeenCalledWith(
            "google/gemini-3.8-flash",
            expect.objectContaining({key: "google/gemini-3.8-flash"}),
        )
    })

    it("a group that needs a sign-in offers it", () => {
        renderList()
        fireEvent.click(screen.getByRole("button", {name: "Sign in"}))
        expect(signIn).toHaveBeenCalledOnce()
    })

    it("search matches the raw id it does not show, and says when nothing matches", () => {
        renderList()
        const search = screen.getByPlaceholderText("Search models")
        fireEvent.change(search, {target: {value: "google/gemini"}})
        expect(screen.getByText("Gemini 3.8 Flash")).toBeTruthy()
        expect(screen.queryByText("Claude Sonnet 5.5")).toBeNull()
        fireEvent.change(search, {target: {value: "zzz"}})
        expect(screen.getByText(/zzz/)).toBeTruthy()
    })

    it("a failed read offers Retry, and the providers stay in reach", () => {
        const onRetry = vi.fn()
        const {onManage} = renderList({state: {kind: "error", onRetry}})
        fireEvent.click(screen.getByRole("button", {name: "Retry"}))
        expect(onRetry).toHaveBeenCalledOnce()
        fireEvent.click(screen.getByRole("button", {name: "Manage model providers"}))
        expect(onManage).toHaveBeenCalledOnce()
    })

    // jsdom has no layout: every box is placed by hand. The list's top is at 100 and it is
    // 300px high.
    const withLayout = (group: {top: number; height: number}, row: {top: number}) => {
        const box = (top: number, height: number) =>
            ({
                top,
                height,
                bottom: top + height,
                left: 0,
                right: 0,
                width: 0,
                x: 0,
                y: top,
            }) as DOMRect
        const original = Element.prototype.getBoundingClientRect
        Element.prototype.getBoundingClientRect = function (this: Element) {
            if (this.tagName === "SECTION") return box(group.top, group.height)
            if (this.getAttribute("aria-pressed") === "true") return box(row.top, 50)
            if (this.getAttribute("data-testid") === "model-picker-list") return box(100, 300)
            return original.call(this)
        }
        Object.defineProperty(HTMLElement.prototype, "clientHeight", {
            configurable: true,
            get: () => 300,
        })
        try {
            renderList()
            return screen.getByTestId("model-picker-list").scrollTop
        } finally {
            Element.prototype.getBoundingClientRect = original
            delete (HTMLElement.prototype as {clientHeight?: number}).clientHeight
        }
    }

    it("opens with the current model's group head at the top of the list", () => {
        // The group starts 300px into the list and fits in it.
        expect(withLayout({top: 400, height: 100}, {top: 432})).toBe(300)
    })

    it("centres the current model when its group is taller than the list", () => {
        // The row is 900px into the list: (300 - 50) / 2 above it stays in view.
        expect(withLayout({top: 400, height: 1000}, {top: 1000})).toBe(900 - 125)
    })
})
