import {fireEvent} from "@testing-library/react"
import {vi} from "vitest"

import type {ClientToolOutputHandler} from "../../../src/clientTools/ClientToolPart"
import {QuestionDock} from "../../../src/dock/question/QuestionDock"
import type {DockAccess} from "../../../src/dock/types"
import type {ClientToolMeta} from "../../../src/skin"

import {dockEntry, renderDocks} from "./renderDock"

export const request = (
    properties: Record<string, unknown>,
    required: string[] = [],
    extra: Record<string, unknown> = {},
) => ({
    message: "Where should I deploy the new build?",
    requestedSchema: {type: "object", properties, required, ...extra},
})

export const metaOf = (input: unknown, overrides: Partial<ClientToolMeta> = {}): ClientToolMeta =>
    ({
        toolCallId: "call_1",
        toolName: "request_input",
        state: "input-available",
        input,
        output: undefined,
        settled: false,
        part: {},
        ...overrides,
    }) as unknown as ClientToolMeta

/** A fresh store per test: drafts and the layout pick live in localStorage. */
export const installStorage = (): Storage => {
    let store = new Map<string, string>()
    const stub: Storage = {
        get length() {
            return store.size
        },
        clear: () => void (store = new Map()),
        getItem: (key) => store.get(key) ?? null,
        key: (index) => [...store.keys()][index] ?? null,
        removeItem: (key) => void store.delete(key),
        setItem: (key, value) => void store.set(key, String(value)),
    }
    Object.defineProperty(window, "localStorage", {value: stub, configurable: true})
    return stub
}

/** One `QuestionDock` in a real stack. */
export const renderQuestion = (
    input: unknown,
    {
        settle = vi.fn<ClientToolOutputHandler>(() => true),
        access = {kind: "can-answer"},
        meta = {},
    }: {
        settle?: ReturnType<typeof vi.fn<ClientToolOutputHandler>>
        access?: DockAccess
        meta?: Partial<ClientToolMeta>
    } = {},
) => {
    const view = renderDocks([
        dockEntry(
            "call_1",
            () => (
                <QuestionDock
                    meta={metaOf(input, meta)}
                    settle={settle}
                    asker="Release Notes Writer"
                    access={access}
                />
            ),
            {kind: "question", name: "Release Notes Writer", status: "Has a question"},
        ),
    ])
    return {...view, settle}
}

/** A key on whatever has focus, as a person presses it. */
export const press = (key: string, init: KeyboardEventInit = {}) => {
    fireEvent.keyDown(document.activeElement ?? document.body, {key, ...init})
}

/** The output the dock sent with its last answer. */
export const lastOutput = (settle: ReturnType<typeof vi.fn<ClientToolOutputHandler>>) =>
    settle.mock.calls.at(-1)?.[0].output
