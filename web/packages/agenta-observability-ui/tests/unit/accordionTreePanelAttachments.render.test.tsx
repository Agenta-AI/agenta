/** @vitest-environment jsdom */
import {act, type ReactNode} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, describe, expect, it, vi} from "vitest"

vi.mock("next/dynamic", () => ({
    default: () => () => null,
}))

vi.mock("@agenta/editor/editor", () => ({
    Editor: () => null,
    EditorProvider: ({children}: {children: ReactNode}) => <>{children}</>,
    DrillInProvider: ({children}: {children: ReactNode}) => <>{children}</>,
    useLexicalComposerContext: () => [{dispatchCommand: vi.fn()}],
    ON_CHANGE_LANGUAGE: "ON_CHANGE_LANGUAGE",
    SET_MARKDOWN_VIEW: "SET_MARKDOWN_VIEW",
    SearchPlugin: () => null,
}))

import AccordionTreePanel from "../../src/traceDrawer/AccordionTreePanel"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const PAYLOAD_BASE64 = Buffer.from("sample payload").toString("base64")

let root: Root | undefined
let host: HTMLDivElement | undefined

afterEach(() => {
    if (root) act(() => root!.unmount())
    root = undefined
    host?.remove()
    host = undefined
    vi.restoreAllMocks()
})

const mountPanel = (value: Record<string, unknown>) => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() => {
        root!.render(<AccordionTreePanel value={value} label="Outputs" defaultCollapsed />)
    })
    return host
}

describe("AccordionTreePanel file attachments", () => {
    it("omits download for allowlisted inert attachments", () => {
        const createdBlobs: Blob[] = []
        vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
            createdBlobs.push(obj as Blob)
            return `blob:${window.location.origin}/${createdBlobs.length}`
        })

        const container = mountPanel({
            attachments: [
                {
                    filename: "report.pdf",
                    format: "application/pdf",
                    file_data: `data:application/pdf;base64,${PAYLOAD_BASE64}`,
                },
            ],
        })

        expect(createdBlobs).toHaveLength(1)
        expect(createdBlobs[0].type).toBe("application/pdf")

        const link = container.querySelector("a")
        expect(link).not.toBeNull()
        expect(link?.getAttribute("href")).toBe(`blob:${window.location.origin}/1`)
        expect(link?.hasAttribute("download")).toBe(false)
    })

    it("adds download with filename for non-allowlisted attachments even when format claims application/pdf", () => {
        const createdBlobs: Blob[] = []
        vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
            createdBlobs.push(obj as Blob)
            return `blob:${window.location.origin}/${createdBlobs.length}`
        })

        const container = mountPanel({
            attachments: [
                {
                    filename: "report.pdf",
                    format: "application/pdf",
                    file_data: `data:text/html;base64,${PAYLOAD_BASE64}`,
                },
            ],
        })

        expect(createdBlobs).toHaveLength(1)
        expect(createdBlobs[0].type).toBe("application/octet-stream")

        const link = container.querySelector("a")
        expect(link).not.toBeNull()
        expect(link?.getAttribute("href")).toBe(`blob:${window.location.origin}/1`)
        expect(link?.getAttribute("download")).toBe("report.pdf")
    })

    it("adds download for SVG and XHTML attachments", () => {
        const createdBlobs: Blob[] = []
        vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
            createdBlobs.push(obj as Blob)
            return `blob:${window.location.origin}/${createdBlobs.length}`
        })

        const container = mountPanel({
            attachments: [
                {
                    filename: "diagram.svg",
                    format: "image/svg+xml",
                    file_data: `data:image/svg+xml;base64,${PAYLOAD_BASE64}`,
                },
                {
                    filename: "page.xhtml",
                    file_data: `data:application/xhtml+xml;base64,${PAYLOAD_BASE64}`,
                },
            ],
        })

        expect(createdBlobs.map((b) => b.type)).toEqual([
            "application/octet-stream",
            "application/octet-stream",
        ])

        const links = [...container.querySelectorAll("a")]
        expect(links).toHaveLength(2)
        expect(links[0]?.getAttribute("download")).toBe("diagram.svg")
        expect(links[1]?.getAttribute("download")).toBe("page.xhtml")
    })

    it("offers a download for http and https links only", () => {
        const container = mountPanel({
            attachments: [
                {filename: "a.txt", file_data: "javascript:alert(1)"},
                {filename: "b.txt", file_data: "java\tscript:alert(1)"},
                {filename: "c.txt", file_data: " JavaScript:alert(1)"},
                {filename: "d.txt", file_data: "vbscript:msgbox(1)"},
                {filename: "e.txt", file_data: "https://example.test/e.txt"},
            ],
        })

        const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"))
        expect(hrefs).toEqual(["https://example.test/e.txt"])
        expect(container.textContent).not.toContain("a.txt")
    })
})
