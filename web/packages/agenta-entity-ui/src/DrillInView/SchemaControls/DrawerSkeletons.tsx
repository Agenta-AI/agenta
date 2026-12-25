import {cn} from "@agenta/ui/styles"
import {SkeletonBlock} from "@agenta/ui/ui"

/** The tools as `MarkdownToolbar` draws them in a pane: the style menu, then the icon groups. */
export function MarkdownToolbarSkeleton({className}: {className?: string}) {
    return (
        <div aria-hidden className={cn("flex items-center gap-1 overflow-hidden", className)}>
            <SkeletonBlock className="h-4 w-16 shrink-0" />
            {[4, 2, 2].map((count, group) => (
                <span key={group} className="flex shrink-0 items-center gap-1">
                    <span className="mx-1 h-4 w-px bg-border-muted" />
                    {Array.from({length: count}, (_, i) => (
                        <span key={i} className="flex size-6 items-center justify-center">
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
            <div className="flex min-h-10 shrink-0 items-center border-0 border-b border-solid border-border-muted px-3 py-1.5">
                <MarkdownToolbarSkeleton />
            </div>
            <MarkdownBodySkeleton />
        </div>
    )
}

/** The text lines alone, for a host that draws its own toolbar band. */
export function MarkdownBodySkeleton() {
    return (
        <div aria-busy className="flex flex-col gap-3 p-3">
            <SkeletonBlock className="h-5 w-2/5" />
            <SkeletonBlock className="h-3" />
            <SkeletonBlock className="h-3 w-4/5" />
            <SkeletonBlock className="mt-3 h-4 w-1/3" />
            <SkeletonBlock className="h-3 w-3/5" />
            <SkeletonBlock className="h-3 w-1/2" />
        </div>
    )
}
