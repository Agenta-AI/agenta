import {useState, type ReactNode} from "react"

import {type AppAccess} from "@agenta/entities/drive"
import {AccessQuestion, GrantSheet} from "@agenta/entity-ui/drive"
import type {Meta, StoryObj} from "@storybook/nextjs"

import {APP_DIR} from "../../../fixtures/htmlApp"

/**
 * The file-access dialogs. The question an app raises for what it tried (reading, or changing
 * files) with Allow / Don't allow, and the ⋯ "File access…" setting with the full choice.
 */
const meta = {
    title: "@agenta/entity-ui/Drive/HtmlApp/GrantSheet",
    component: GrantSheet,
    parameters: {layout: "padded"},
    tags: ["!autodocs"],
} satisfies Meta<typeof GrantSheet>

export default meta
type Story = StoryObj<typeof meta>

/**
 * The right pane the Files view fills, as `env.sheetContainer()` hands it to the dialogs: the
 * dialog is confined to it. No harness row: the capture shows only the pane and its dialog.
 */
const Pane = ({children}: {children: (pane: HTMLDivElement) => ReactNode}) => {
    const [pane, setPane] = useState<HTMLDivElement | null>(null)
    return (
        <div
            ref={setPane}
            data-testid="files-pane"
            className="ag-panel-raised relative flex h-[640px] w-[440px] flex-col overflow-hidden border border-solid border-border"
        >
            {pane ? children(pane) : null}
        </div>
    )
}

const Question = ({need, container}: {need: "read" | "write"; container: HTMLElement}) => {
    const [open, setOpen] = useState(true)
    return (
        <AccessQuestion
            open={open}
            appName="Retro board"
            dir={APP_DIR}
            need={need}
            container={container}
            onAnswer={() => setOpen(false)}
            onCancel={() => setOpen(false)}
        />
    )
}

const Setting = ({
    current,
    canWrite,
    container,
}: {
    current: AppAccess | null
    canWrite: boolean
    container: HTMLElement
}) => {
    const [open, setOpen] = useState(true)
    return open ? (
        <GrantSheet
            open
            appName="Retro board"
            dir={APP_DIR}
            current={current}
            canWrite={canWrite}
            container={container}
            onCancel={() => setOpen(false)}
            onSave={() => setOpen(false)}
        />
    ) : null
}

/** The app's first read: "Let Retro board read files in …?" */
export const ReadQuestion: Story = {
    render: () => <Pane>{(pane) => <Question need="read" container={pane} />}</Pane>,
}

/** The app's first write: "Let Retro board change files in …?"; Allow gives read and write. */
export const WriteQuestion: Story = {
    render: () => <Pane>{(pane) => <Question need="write" container={pane} />}</Pane>,
}

/** The ⋯ setting with read stored: Read, Read and write, None; read preselected. */
export const SettingRead: Story = {
    render: () => <Pane>{(pane) => <Setting current="read" canWrite container={pane} />}</Pane>,
}

/** Never answered: nothing preselected, Save waits for a choice. */
export const SettingNotSet: Story = {
    render: () => <Pane>{(pane) => <Setting current={null} canWrite container={pane} />}</Pane>,
}

/** Uploads disabled for this drive: only Read and None are offered. */
export const SettingWriteHidden: Story = {
    render: () => (
        <Pane>{(pane) => <Setting current="read-write" canWrite={false} container={pane} />}</Pane>
    ),
}

/** Confined to a pane (the Files pane in the drive): only the pane is masked, the rest stays live. */
export const ContainedInPane: Story = {
    render: () => (
        <div className="flex h-[640px] gap-3 text-xs">
            <textarea
                className="w-[300px] rounded border border-solid border-colorBorder bg-colorBgContainer p-2 text-colorText"
                defaultValue="The chat column stays usable while the dialog is open."
            />
            <Pane>{(pane) => <Setting current="read" canWrite container={pane} />}</Pane>
        </div>
    ),
}
