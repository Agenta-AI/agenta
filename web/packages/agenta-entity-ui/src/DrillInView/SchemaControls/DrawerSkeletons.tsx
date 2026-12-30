import {cn} from "@agenta/ui/styles"
import {SkeletonBlock} from "@agenta/ui/ui"

const ToolDivider = () => <span className="mx-1 h-4 w-px shrink-0 bg-border-muted" />

/** The tools of a document: the style menu, then the icon groups. */
function MarkdownToolbarSkeleton() {
    return (
        <div aria-hidden className="flex items-center gap-0.5 overflow-hidden">
            <SkeletonBlock className="ml-2.5 mr-2 h-4 w-16 shrink-0" />
            {[4, 2, 2].map((count, group) => (
                <span key={group} className="flex shrink-0 items-center gap-0.5">
                    <ToolDivider />
                    {Array.from({length: count}, (_, i) => (
                        <span key={i} className="flex size-7 items-center justify-center">
                            <SkeletonBlock shape="mark" className="size-4" />
                        </span>
                    ))}
                </span>
            ))}
        </div>
    )
}

/** The whole Markdown editor: its bar over the text lines. */
export function MarkdownEditorSkeleton() {
    return (
        <div aria-busy className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center border-0 border-b border-solid border-border-muted px-1.5 pb-1 pt-2">
                <MarkdownToolbarSkeleton />
            </div>
            <MarkdownBodySkeleton className="px-4 py-5" />
        </div>
    )
}

function MarkdownBodySkeleton({className}: {className?: string}) {
    return (
        <div aria-busy className={cn("flex flex-col gap-3 p-3", className)}>
            <SkeletonBlock className="h-5 w-2/5" />
            <SkeletonBlock className="h-3" />
            <SkeletonBlock className="h-3 w-4/5" />
            <SkeletonBlock className="mt-3 h-4 w-1/3" />
            <SkeletonBlock className="h-3 w-3/5" />
            <SkeletonBlock className="h-3 w-1/2" />
        </div>
    )
}
