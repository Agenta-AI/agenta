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

    it("dates a turn that has no message of its own by when it was sent", () => {
        render(<MetaLine {...meta} sentAt={Date.now() - 60_000} onRetry={() => {}} />, {wrapper})
        expect(document.body.textContent).toMatch(/1m ago|1 minute/)
        expect(screen.getByRole("button", {name: "Run again"})).toBeTruthy()
    })
})
