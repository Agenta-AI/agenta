// @vitest-environment jsdom
import {createRef, useState} from "react"

import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    ComposerModelMenu,
    type ComposerModel,
} from "../../../../src/components/composer/ComposerModelMenu"

import {stubWindow} from "./media"

afterEach(cleanup)

const model: ComposerModel = {
    groups: [{key: "a", label: "Anthropic", options: [{value: "sonnet", label: "Sonnet 5.5"}]}],
    value: "sonnet",
    onPick: vi.fn(),
}

const ModelHost = () => {
    const [open, setOpen] = useState(false)
    return (
        <ComposerModelMenu
            model={model}
            open={open}
            onOpenChange={setOpen}
            anchorRef={createRef()}
            touch
        />
    )
}

describe("the model menu on a tablet", () => {
    it("shows no key hints on touch", async () => {
        stubWindow({touch: true, compact: false})
        render(<ModelHost />)
        await act(async () => fireEvent.click(screen.getByRole("button", {name: /^Model:/})))
        expect(screen.queryByText("move")).toBeNull()
    })
})
