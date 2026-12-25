import type {Meta, StoryObj} from "@storybook/nextjs"

import {MoreIdeasDialog} from "../../../../mobile/src/features/builder-page/MoreIdeasDialog"
import {NewBuilderChat} from "../../../../mobile/src/features/builder-page/NewBuilderChat"
import {PageQuickActions} from "../../../../mobile/src/features/builder-page/PageQuickActions"

const noop = () => undefined

/**
 * The middle of the builder page for a new chat (B01) and with "More ideas" open (B02): the
 * conversation's empty state and what sits above the composer. The hero, the title, the quick
 * actions and the ideas dialog are the page's own components, in the same
 * `@container/builder-chat` wrapper `BuilderPageChat` gives them. The page header and the
 * composer are left out: the header needs the page's routing and the composer a live
 * conversation, and a drawn stand-in for either would not be the app.
 */
const NewChatFrame = ({ideas, phone = false}: {ideas: boolean; phone?: boolean}) => (
    <div
        data-testid="builder-page-story"
        className={
            phone
                ? "flex h-[844px] w-[390px] flex-col bg-background"
                : "flex h-[820px] w-[960px] flex-col bg-background"
        }
    >
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-8">
            <NewBuilderChat heroState="idle" />
            {/* Above the composer, as `BuilderPageChat` mounts it in a new chat (B01). */}
            <div className="w-full max-w-[680px]">
                <div className="@container/builder-chat px-3 pb-2">
                    <PageQuickActions onFill={noop} onPickAgent={noop} onMoreIdeas={noop} />
                </div>
            </div>
        </div>
        <MoreIdeasDialog open={ideas} onOpenChange={noop} onPick={noop} container={null} />
    </div>
)

const meta = {
    title: "BuilderLayout/builder-page/Builder page",
    component: NewChatFrame,
    parameters: {layout: "centered"},
    args: {ideas: false},
} satisfies Meta<typeof NewChatFrame>

export default meta
type Story = StoryObj<typeof meta>

/** B01: a new chat with the hero, the line, the three actions and "More ideas". */
export const NewChat: Story = {}

/** B02: "More ideas" open on "All". */
export const MoreIdeas: Story = {args: {ideas: true}}

/** B01 at 390 px: the actions scroll sideways in one row. */
export const NewChatPhone: Story = {
    args: {phone: true},
    parameters: {viewport: {defaultViewport: "mobile1"}},
}

/** B02 at 390 px. */
export const MoreIdeasPhone: Story = {
    args: {ideas: true, phone: true},
    parameters: {viewport: {defaultViewport: "mobile1"}},
}
