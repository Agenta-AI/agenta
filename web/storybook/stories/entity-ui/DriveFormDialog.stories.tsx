import {DriveFormDialog} from "@agenta/entity-ui/drive"
import type {Meta, StoryObj} from "@storybook/nextjs"

// Settings → Drives: one dialog creates a drive (the slug follows the name until edited) and edits
// one (the slug shows but is locked). A created drive is always shared, so there is no choice.
const meta = {
    title: "@agenta/entity-ui/Drive/Drive form dialog",
    component: DriveFormDialog,
    parameters: {layout: "centered"},
    args: {onClosed: () => undefined},
} satisfies Meta<typeof DriveFormDialog>

export default meta
type Story = StoryObj<typeof meta>

export const Create: Story = {}

export const Edit: Story = {
    args: {
        mount: {
            id: "m1",
            slug: "price-lists",
            name: "Price lists",
            description: "Current enterprise and self-serve prices.",
        },
    },
}
