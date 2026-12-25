import {ErrorBlock} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"

/** A pane tab whose content did not load. */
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
        <ErrorBlock title={text} onRetry={onRetry} retrying={retrying} />
    </PaneBody>
)
