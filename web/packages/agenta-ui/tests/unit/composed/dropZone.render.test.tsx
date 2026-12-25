// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {DropOverlay, DropZone} from "../../../src/composed"

afterEach(cleanup)

it("files over a list show the upload icon with the line, and a drop takes them", () => {
    const onFiles = vi.fn()
    const {container} = render(
        <DropOverlay label="Drop files to add" onFiles={onFiles}>
            <p>list</p>
        </DropOverlay>,
    )
    const list = container.firstElementChild!
    const file = new File(["a"], "a.md")
    const dataTransfer = {types: ["Files"], files: [file]}
    fireEvent.dragEnter(list, {dataTransfer})
    expect(screen.getByText("Drop files to add").querySelector("svg")).toBeTruthy()
    fireEvent.drop(list, {dataTransfer})
    expect(onFiles).toHaveBeenCalledWith([file])
    expect(screen.queryByText("Drop files to add")).toBeNull()
})

it("says which upload it reads", () => {
    render(
        <DropZone
            state={{kind: "busy", title: "Reading the upload", text: "support-skill.zip"}}
            onFiles={() => undefined}
            overLabel="Drop to upload"
            browseLabel="Browse files"
        />,
    )
    expect(screen.getByText("support-skill.zip")).toBeTruthy()
})
