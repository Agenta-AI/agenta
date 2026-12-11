// @vitest-environment jsdom
//
// The refusal's own sentence has to reach the composer on `/m`, which is the production default.
//
// A refused send said only "Message wasn't sent", because the send path cancelled the 422
// body and threw the status number. The package now reads that body and the chip states the
// reason, and both are pinned in `@agenta/chat`. What was NOT pinned is this app's own call site
// — the one line in the composer's catch that puts `describeRefusedSend(error)` on the rejection —
// so replacing it with a hardcoded string left every suite green.
import {act} from "react"

import {useComposerAttachments} from "@agenta/chat/hooks"
import {SendRefusedError} from "@agenta/chat/model"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeAll, describe, expect, it, vi} from "vitest"

import {Composer} from "@/features/chat/Composer"

// Who may add a provider is a query; this case is about the refusal, not the rights.
vi.mock("@/features/context/useProjectPermission", () => ({useProjectPermission: () => true}))
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

beforeAll(() => {
    // Lexical measures the DOM selection to decide whether to scroll the caret into view, and it
    // measures a Range when the selection sits in a text node. jsdom implements no Range geometry,
    // so that call throws from Lexical's own microtask, outside `act`, and escapes the case as an
    // unhandled error even though every assertion passes.
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => new DOMRect(),
    })
    Object.defineProperty(Range.prototype, "getClientRects", {
        configurable: true,
        value: () => [],
    })
})

let root: Root | undefined
let host: HTMLDivElement | undefined

afterEach(() => {
    if (root) act(() => root!.unmount())
    root = undefined
    host = undefined
})

const settle = async () => {
    for (let i = 0; i < 6; i++) {
        await act(async () => {
            await Promise.resolve()
        })
    }
}

/**
 * The composer takes its attachments state from the caller, so the harness holds the real hook
 * the way the conversation screen does. The rejection this case reads is written to that state.
 */
const ComposerHarness = ({onSend}: {onSend: () => Promise<never>}) => {
    const attachments = useComposerAttachments({sessionId: "session-1"})
    return (
        <Composer
            entityId="revision-1"
            sessionId="session-1"
            attachments={attachments}
            onSend={onSend}
        />
    )
}

/** Mount the composer with a send that refuses the way the invoke lane does. */
const mountWithRefusal = async (error: unknown) => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
        root!.render(
            <Provider store={createStore()}>
                <ComposerHarness onSend={() => Promise.reject(error)} />
            </Provider>,
        )
    })
    await settle()
}

const editor = () => document.querySelector<HTMLElement>('[aria-label="Chat message"]')

/** Type and press Enter, the way a person sends. */
const send = async (text: string) => {
    // The editor is a lazy chunk; give it time to load.
    const input = await vi.waitFor(
        () => {
            const found = editor()
            if (!found) throw new Error("the composer's editor never mounted")
            return found
        },
        {timeout: 5_000},
    )
    await act(async () => {
        input.focus()
        input.dispatchEvent(new InputEvent("beforeinput", {bubbles: true, data: text}))
        input.textContent = text
        input.dispatchEvent(new InputEvent("input", {bubbles: true, data: text}))
    })
    await settle()
    await act(async () => {
        input.dispatchEvent(
            new KeyboardEvent("keydown", {key: "Enter", keyCode: 13, which: 13, bubbles: true}),
        )
    })
    await settle()
}

const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ").trim()

describe("mobile composer: a send the server refused", () => {
    it("states the refusal's own reason, not just that the message did not go", async () => {
        await mountWithRefusal(
            new SendRefusedError({
                status: 422,
                statedReason: "No model provider is configured.",
                refusalCode: "secret_missing",
            }),
        )
        await send("hello")

        expect(text()).toContain("Not sent. No model provider is configured.")
    })

    it("keeps the standing wording when the refusal stated nothing", async () => {
        // A rejection with no refusal behind it at all reads the same as it always did, which is
        // what stops this becoming a worse message than the one it replaced.
        await mountWithRefusal(new Error("boom"))
        await send("hello")

        expect(text()).toContain("Not sent. Try again.")
    })
})
