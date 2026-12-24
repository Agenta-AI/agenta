// @vitest-environment jsdom
/** A settled turn's meta line: no figure that counts nothing, and a time for every turn. */
import type {ReactNode} from "react"

import {cleanup, render, screen} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {afterEach, describe, expect, it} from "vitest"

import {MetaLine} from "../../../src/transcript/MetaLine"

const wrapper = ({children}: {children: ReactNode}) => (
    <Provider store={createStore()}>{children}</Provider>
)
const meta = {messageId: "m-unseen", timePending: false, always: true}

describe("MetaLine", () => {
    afterEach(cleanup)

    it("leaves out tokens and cost a stopped run never spent", () => {
        render(<MetaLine {...meta} figures={{totalTokens: 0, totalCost: 0}} />, {wrapper})
        expect(document.body.textContent).not.toMatch(/0 tokens|\$0/)
    })

    it("keeps the figures a run spent", () => {
        render(<MetaLine {...meta} figures={{totalTokens: 3200, totalCost: 0.04}} />, {wrapper})
        expect(document.body.textContent).toContain("3.2K")
    })

    it("a turn where nothing ran is its words and Run again, with no time or figures", () => {
        render(
            <MetaLine
                {...meta}
                note="Stopped before it started"
                figures={{totalTokens: 900, totalCost: 0.01}}
                onRetry={() => {}}
            />,
            {wrapper},
        )
        expect(document.body.textContent).toBe("Stopped before it started")
        expect(screen.getByRole("button", {name: "Run again"})).toBeTruthy()
    })
})
