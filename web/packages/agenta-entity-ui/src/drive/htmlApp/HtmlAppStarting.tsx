/** The app's first shape, until its document is ready. */
import {SkeletonBlock} from "@agenta/ui/ui"

import {useHtmlAppChrome, type HtmlAppHeader} from "./useHtmlAppChrome"

export const HtmlAppSkeleton = () => (
    <div data-slot="run-starting" className="flex min-h-0 flex-1 flex-col gap-2 p-4">
        <SkeletonBlock className="w-2/5" />
        <SkeletonBlock shape="soft" className="h-9" />
        <SkeletonBlock shape="soft" className="h-9" />
        <SkeletonBlock shape="soft" className="h-9" />
    </div>
)

/** Already starting: a reload would do the same again. */
const reloadsNothing = () => undefined

/** Holds the pane while the text, the manifest or the host is on its way. */
export function HtmlAppStarting({header}: {header: HtmlAppHeader}) {
    useHtmlAppChrome({header, onReload: reloadsNothing, onBack: null})
    return <HtmlAppSkeleton />
}
