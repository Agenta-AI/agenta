import {useState} from "react"

import type {AppAccess} from "@agenta/entities/drive"
import {AccessQuestion, AccessSetting} from "@agenta/entity-ui/drive"
import type {PaneLayout} from "@agenta/ui/pane"
import type {Meta, StoryObj} from "@storybook/nextjs"

import {AppPane} from "./AppPane"

/**
 * The file-access dialogs. The question an app raises for what it tried (reading, or changing
 * files), and the More › "File access…" setting with the full choice.
 */
const meta = {
    title: "@agenta/entity-ui/Drive/HtmlApp/AppAccessDialogs",
    component: AccessSetting,
    parameters: {layout: "padded"},
    tags: ["!autodocs"],
} satisfies Meta<typeof AccessSetting>

export default meta
type Story = StoryObj

const PHONE: PaneLayout = {kind: "phone"}
const NARROW: PaneLayout = {kind: "docked", size: "narrow"}

const Question = ({
    need,
    writeUnavailable = false,
}: {
    need: "read" | "change"
    writeUnavailable?: boolean
}) => {
    const [open, setOpen] = useState(true)
    return (
        <AccessQuestion
            open={open}
            appName="refund-board"
            folder="reports"
            need={need}
            writeUnavailable={writeUnavailable}
            onAnswer={() => setOpen(false)}
        />
    )
}

const Setting = ({current, canWrite = true}: {current: AppAccess | null; canWrite?: boolean}) => {
    const [open, setOpen] = useState(true)
    return (
        <AccessSetting
            open={open}
            appName="refund-board"
            folder="reports"
            current={current}
            canWrite={canWrite}
            onCancel={() => setOpen(false)}
            onSave={() => setOpen(false)}
        />
    )
}

const NAME = "refund-board.html"

/** The app's first read. */
export const ReadQuestion: Story = {
    render: () => (
        <AppPane name={NAME}>
            <Question need="read" />
        </AppPane>
    ),
}

/** The question covers the pane only: the field beside it stays usable. */
export const QuestionBesideChat: Story = {
    render: () => (
        <div className="flex gap-4">
            <textarea aria-label="Chat" className="w-72" />
            <AppPane name={NAME}>
                <Question need="read" />
            </AppPane>
        </div>
    ),
}

/** The app's first write: Read or Edit. */
export const ChangeQuestion: Story = {
    render: () => (
        <AppPane name={NAME}>
            <Question need="change" />
        </AppPane>
    ),
}

/** The app also asks to change files, and the folder is read only. */
export const WriteNotPossible: Story = {
    render: () => (
        <AppPane name={NAME}>
            <Question need="read" writeUnavailable />
        </AppPane>
    ),
}

/** The question at 320px. */
export const ReadQuestionNarrow: Story = {
    render: () => (
        <AppPane name={NAME} layout={NARROW} className="h-[440px] w-[320px]">
            <Question need="read" />
        </AppPane>
    ),
}

/** More › File access… with read stored. */
export const SettingRead: Story = {
    render: () => (
        <AppPane name={NAME}>
            <Setting current="read" />
        </AppPane>
    ),
}

/** Never answered: nothing is chosen, and Save waits for a choice. */
export const SettingNotSet: Story = {
    render: () => (
        <AppPane name={NAME}>
            <Setting current={null} />
        </AppPane>
    ),
}

/** On a phone: a sheet, with no Edit. */
export const SettingPhone: Story = {
    render: () => (
        <AppPane name={NAME} layout={PHONE} className="h-[560px] w-[390px]">
            <Setting current="read" canWrite={false} />
        </AppPane>
    ),
}
