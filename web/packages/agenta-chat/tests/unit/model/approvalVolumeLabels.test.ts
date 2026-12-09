/** A volume tool's approval card says "Volume", not the `drive_id` wire name (#8990). */
import {describe, expect, it} from "vitest"

import {readableFieldRows} from "../../../src/model/approvalDescribers/approvalText"
import {describeApproval} from "../../../src/model/approvalPreview"

const gate = (toolName: string, input: unknown) => ({toolName, input, manifest: undefined}) as never

const VOLUME_ID = "01a03952-d243-7890-aafa-8f1c6a42672a"

const titles = (toolName: string, input: unknown) =>
    describeApproval(gate(toolName, input)).items.map((item) => item.title)

describe("volume tool approval rows", () => {
    it("labels write_drive's drive_id as Volume", () => {
        const items = describeApproval(
            gate("write_drive", {drive_id: VOLUME_ID, path: "notes.md", content: "hi"}),
        ).items
        expect(items.find((item) => item.detail === VOLUME_ID)?.title).toBe("Volume")
        expect(items.map((item) => item.title)).not.toContain("Drive id")
    })

    it("labels read_drive's drive_id as Volume", () => {
        expect(titles("read_drive", {drive_id: VOLUME_ID, path: "notes.md"})).toContain("Volume")
    })

    it("applies under a harness wrapper name too", () => {
        expect(titles("mcp__agenta-tools__write_drive", {drive_id: VOLUME_ID})).toContain("Volume")
    })

    it("keeps a third-party tool's own drive_id label", () => {
        expect(titles("mcp__gdrive__write_drive", {drive_id: VOLUME_ID})).toContain("Drive id")
        expect(titles("upload_file", {drive_id: VOLUME_ID})).toContain("Drive id")
    })

    it("leaves the other fields of a volume tool labelled by name", () => {
        expect(titles("write_drive", {drive_id: VOLUME_ID, path: "notes.md"})).toContain("Path")
    })
})

describe("field labels and Object.prototype names", () => {
    it("labels an argument named like an Object.prototype member by its own name", () => {
        expect(titles("some_tool", {constructor: "example", toString: "text"})).toEqual([
            "Constructor",
            "To string",
        ])
    })

    it("reads only own keys of a label map", () => {
        const rows = readableFieldRows(
            {constructor: "example", drive_id: VOLUME_ID},
            {
                labels: {drive_id: "Volume"},
            },
        )
        expect(rows.map((row) => row.title)).toEqual(["Constructor", "Volume"])
    })
})
