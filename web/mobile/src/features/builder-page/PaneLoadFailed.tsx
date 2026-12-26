import {LoadErrorBanner} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"

/** A pane tab whose content did not load: one line with Retry over an empty body. */
export const PaneLoadFailed = ({
    text,
    onRetry,
    retrying,
}: {
    text: string
    onRetry: () => void
    retrying?: boolean
}) => (
    <PaneBody>
        <LoadErrorBanner text={text} onRetry={onRetry} retrying={retrying} />
    </PaneBody>
)
