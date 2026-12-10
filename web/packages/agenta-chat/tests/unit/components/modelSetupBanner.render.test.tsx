import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {ModelSetupBanner} from "../../../src/components/ModelSetupBanner"

const setup = vi.hoisted(() => ({
    value: {
        blocked: true,
        loading: false,
        answered: true,
        canFix: false,
        message: undefined as string | undefined,
    },
}))

vi.mock("../../../src/hooks/useAgentModelSetup", () => ({
    useAgentModelSetup: () => setup.value,
}))

describe("ModelSetupBanner", () => {
    afterEach(cleanup)
    beforeEach(() => {
        setup.value.message = undefined
    })

    it("says no model is set up, and a viewer learns who can fix it", () => {
        setup.value.canFix = true
        render(<ModelSetupBanner revisionId="rev-1" onSetUp={() => {}} />)
        expect(screen.getByText("No model is set up for this agent.")).toBeTruthy()
        setup.value.canFix = false
        cleanup()
        render(<ModelSetupBanner revisionId="rev-1" />)
        expect(
            screen.getByText(
                "No model is set up for this agent. Ask a workspace admin to add one.",
            ),
        ).toBeTruthy()
    })

    it("shows the server's exact fix in place of the general sentence", () => {
        setup.value.message = "Open the provider nogw in Settings and save it once."
        render(<ModelSetupBanner revisionId="rev-1" />)
        expect(
            screen.getByText("Open the provider nogw in Settings and save it once."),
        ).toBeTruthy()
        expect(screen.queryByText(/No model is set up/)).toBeNull()
    })
})
