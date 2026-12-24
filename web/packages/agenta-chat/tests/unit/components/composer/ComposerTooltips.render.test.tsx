// @vitest-environment jsdom
// Every composer tooltip is drawn as the board's: no arrow, aligned to the edge that keeps it in the composer.
import {createRef, type ReactElement} from "react"

import type {Quote} from "@agenta/shared/quotes"
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {ComposerChip} from "../../../../src/components/composer/ComposerChip"
import {ComposerError} from "../../../../src/components/composer/ComposerError"
import {ComposerPlusMenu} from "../../../../src/components/composer/ComposerPlusMenu"
import {ComposerRecorder} from "../../../../src/components/composer/ComposerRecorder"
import {MicButton} from "../../../../src/components/composer/MicButton"
import {QuoteBlock} from "../../../../src/components/composer/QuoteBlock"

import {stubWindow} from "./media"

afterEach(cleanup)

const quote: Quote = {
    id: "q1",
    text: "Octopus ink contains tyrosinase.",
    note: "",
    staged: true,
    stale: false,
    source: {kind: "message", messageId: "m1"},
} as unknown as Quote

/** Hovers the control and returns the tooltip's content element. */
async function tipFor(ui: ReactElement, name: string) {
    stubWindow()
    render(ui)
    await act(async () => fireEvent.pointerMove(screen.getByRole("button", {name})))
    await screen.findByRole("tooltip", {}, {timeout: 2_000})
    return document.querySelector<HTMLElement>('[data-slot="tooltip-content"]')!
}

describe("composer tooltips", () => {
    it.each([
        [
            "the + button",
            <ComposerPlusMenu
                key="plus"
                actions={{onUploadFiles: vi.fn()}}
                anchorRef={createRef<HTMLElement>()}
                compact={false}
                touch={false}
                keyHints
            />,
            "Add files and more",
            "start",
        ],
        [
            "the mic",
            <MicButton key="mic" keyTip label="Dictate" onStart={vi.fn()} />,
            "Dictate",
            "center",
        ],
        [
            "Done while recording",
            <ComposerRecorder
                key="rec"
                startedAt={null}
                compact={false}
                keyTips
                onCancel={vi.fn()}
                onDone={vi.fn()}
            />,
            "Done",
            "end",
        ],
        [
            "the error banner's ×",
            <ComposerError key="err" message="Not sent." onDismiss={vi.fn()} />,
            "Dismiss",
            "end",
        ],
        [
            "the quote's ×",
            <QuoteBlock key="quote" quote={quote} onRemove={vi.fn()} />,
            "Remove the quote",
            "end",
        ],
        [
            "the agent tile",
            <ComposerChip
                key="chip"
                mark={<span />}
                name="Design Audit Greeter"
                remove={{label: "Remove the agent", tip: "Remove agent", onRemove: vi.fn()}}
            />,
            "Remove the agent",
            "start",
        ],
    ])("%s has no arrow and keeps to its edge", async (_label, ui, name, align) => {
        const tip = await tipFor(ui, name)
        expect(tip.getAttribute("data-align")).toBe(align)
        expect(tip.querySelector("svg")).toBeNull()
        expect(tip.className).toMatch(/\bag-tip-fade\b/)
    })
})
