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

    it("shows the general sentence when the check names no fix", () => {
        render(<ModelSetupBanner revisionId="rev-1" />)
        expect(screen.getByText("The model needs setup before this agent can run.")).toBeTruthy()
    })

    it("shows the server's exact fix in place of the general sentence", () => {
        setup.value.message = "Open the provider nogw in Settings and save it once."
        render(<ModelSetupBanner revisionId="rev-1" />)
        expect(
            screen.getByText("Open the provider nogw in Settings and save it once."),
        ).toBeTruthy()
        expect(screen.queryByText("The model needs setup before this agent can run.")).toBeNull()
    })
})
