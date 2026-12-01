import {AskBuilderButton} from "./AskBuilderButton"
import {BuilderAskPane} from "./BuilderAskPane"
import type {BuilderSubject} from "./pageContext"
import {useAskBuilder} from "./useAskBuilder"

/** Ask Builder on a general page: the title row button and the Builder in the right pane. */
export const AskBuilder = ({
    subject,
    workspaceId,
    projectId,
}: {
    subject: BuilderSubject
    workspaceId: string
    projectId: string
}) => {
    const ask = useAskBuilder(subject, workspaceId, projectId)
    return (
        <>
            <AskBuilderButton pressed={ask.open} onClick={ask.toggle} />
            <BuilderAskPane {...ask.pane} />
        </>
    )
}
