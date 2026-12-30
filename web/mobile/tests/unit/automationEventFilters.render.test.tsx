// @vitest-environment jsdom
/** "Done" on an event's filters: it waits for what the event needs to run. */
import {forwardRef, useImperativeHandle} from "react"

import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const catalog = vi.hoisted(() => ({
    form: [{setFieldsValue: () => undefined, getFieldsValue: () => catalog.defaults}],
    defaults: {} as Record<string, unknown>,
    event: null as {name: string; trigger_config: unknown} | null,
    failed: false,
    refetch: vi.fn(),
    validate: (() => Promise.resolve({repo: "agenta"})) as () => Promise<Record<string, unknown>>,
}))

vi.mock("@agenta/entities/gatewayTrigger", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/gatewayTrigger")>()),
    normalizeRepoFilters: (_schema: unknown, values: Record<string, unknown>) => values,
    useTriggerEvent: () => ({
        event: catalog.event,
        isLoading: false,
        failed: catalog.failed,
        retrying: false,
        refetch: catalog.refetch,
    }),
}))
vi.mock("@agenta/entity-ui/gatewayTool", () => ({
    SchemaForm: forwardRef(function SchemaFormStub(_props, ref) {
        useImperativeHandle(ref, () => ({getValues: () => catalog.validate()}))
        return null
    }),
}))
vi.mock("@agenta/entity-ui/gatewayTrigger", () => ({useSchemaFormInstance: () => catalog.form}))

import {EventFilters} from "../../../packages/agenta-automation-ui/src/pickers/EventFilters"

const NEEDS_REPO = {
    name: "Star added",
    trigger_config: {required: ["repo"], properties: {repo: {}}},
}

beforeEach(() => {
    catalog.defaults = {}
    catalog.event = NEEDS_REPO
    catalog.failed = false
    catalog.refetch.mockReset()
    catalog.validate = () => Promise.resolve({repo: "agenta"})
})
afterEach(cleanup)

const show = (stored: Record<string, unknown> = {}) => {
    const onDone = vi.fn()
    render(
        <EventFilters
            integrationKey="github"
            appLabel="GitHub"
            eventKey="GITHUB_STAR_ADDED_EVENT"
            stored={stored}
            onBack={vi.fn()}
            onDone={onDone}
        />,
    )
    return onDone
}
const done = () => screen.getByRole("button", {name: "Done"}) as HTMLButtonElement

describe("the filters of an event", () => {
    it("wait for a required filter", () => {
        show()
        expect(done().disabled).toBe(true)
    })

    it("count a filter that is stored or has a default, and hand back the checked values", async () => {
        catalog.defaults = {repo: "agenta"}
        const onDone = show()
        await act(async () => fireEvent.click(done()))
        expect(onDone).toHaveBeenCalledWith({repo: "agenta"})
        cleanup()
        catalog.defaults = {}
        show({repo: "docs"})
        expect(done().disabled).toBe(false)
    })

    it("stay when the form refuses a value", async () => {
        catalog.validate = () => Promise.reject(new Error("invalid"))
        const onDone = show({repo: "x"})
        await act(async () => fireEvent.click(done()))
        expect(onDone).not.toHaveBeenCalled()
    })

    it("cannot be done when the event did not load, and load again from Retry", () => {
        catalog.event = null
        catalog.failed = true
        show()
        expect(done().disabled).toBe(true)
        fireEvent.click(screen.getByRole("button", {name: "Retry"}))
        expect(catalog.refetch).toHaveBeenCalledTimes(1)
    })
})
