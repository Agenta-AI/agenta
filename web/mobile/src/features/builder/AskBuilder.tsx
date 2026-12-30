import {AskBuilderButton} from "./AskBuilderButton"
import {BuilderAskPane} from "./BuilderAskPane"
import type {BuilderSubject} from "./pageContext"
import {useAskBuilder} from "./useAskBuilder"

/** The title row button and the Builder in the right pane, for a page that holds the state. */
export const AskBuilderControl = ({ask}: {ask: ReturnType<typeof useAskBuilder>}) => (
    <>
        <AskBuilderButton pressed={ask.open} onClick={ask.toggle} />
        <BuilderAskPane {...ask.pane} />
    </>
)

/** Ask Builder on a general page. */
export const AskBuilder = ({
    subject,
    workspaceId,
    projectId,
}: {
    subject: BuilderSubject
    workspaceId: string
    projectId: string
}) => <AskBuilderControl ask={useAskBuilder(subject, workspaceId, projectId)} />
