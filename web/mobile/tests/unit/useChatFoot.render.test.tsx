// @vitest-environment jsdom
import {useRef} from "react"

import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {useChatFoot} from "@/features/chat/useChatFoot"

vi.mock("@agenta/ui/phone", () => ({useIsPhone: () => true}))

const slack = {key: "slack", raised: false}

const Chat = ({stagedCount = 0}: {stagedCount?: number}) => {
    const field = useRef<HTMLTextAreaElement>(null)
    const composerRef = useRef<RichChatInputHandle | null>(null)
    composerRef.current = {
        getMarkdown: () => field.current?.value ?? "",
        focus: () => field.current?.focus(),
    } as RichChatInputHandle
    const {foot, box, onDraft} = useChatFoot({
        hasComposer: true,
        composerRef,
        stagedCount,
        editing: false,
    })
    return (
        <>
            <output>{foot.place}</output>
            <button onClick={() => foot.onWaiting(slack)}>request</button>
            <button onClick={foot.reply}>reply</button>
            <div {...box} hidden={foot.place === "dock"}>
                <textarea
                    ref={field}
                    aria-label="field"
                    onChange={(event) => onDraft(event.target.value)}
                />
            </div>
        </>
    )
}

let now = 0
const place = () => screen.getByRole("status").textContent
const press = (name: string) => act(() => void fireEvent.click(screen.getByText(name)))
const field = () => screen.getByLabelText<HTMLTextAreaElement>("field")
const leave = async () => {
    await act(async () => {
        field().blur()
        await new Promise((done) => requestAnimationFrame(done))
    })
}

beforeEach(() => {
    now = 10_000
    vi.spyOn(performance, "now").mockImplementation(() => now)
})
afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe("the foot of a phone chat", () => {
    it("gives the place of an empty composer to the request, and Reply brings it back", () => {
        render(<Chat />)
        press("request")
        expect(place()).toBe("dock")
        press("reply")
        expect(place()).toBe("reply")
        expect(document.activeElement).toBe(field())
    })

    it("keeps the composer of a person who has a draft or a file in it", () => {
        render(<Chat />)
        fireEvent.change(field(), {target: {value: "wait"}})
        press("request")
        expect(place()).toBe("reply")
        cleanup()
        render(<Chat stagedCount={1} />)
        press("request")
        expect(place()).toBe("reply")
    })

    it("shows the request again when an empty composer is left, also after a tap in the field", async () => {
        render(<Chat />)
        press("request")
        press("reply")
        fireEvent.pointerDown(field())
        now += 5000
        await leave()
        expect(place()).toBe("dock")
    })

    it("stays when the press that took the focus was on a part of the composer", async () => {
        render(<Chat />)
        press("request")
        press("reply")
        fireEvent.pointerDown(field())
        await leave()
        expect(place()).toBe("reply")
    })

    it("comes back for a file that is added while it is hidden", () => {
        const {rerender} = render(<Chat />)
        press("request")
        rerender(<Chat stagedCount={1} />)
        expect(place()).toBe("reply")
    })
})
