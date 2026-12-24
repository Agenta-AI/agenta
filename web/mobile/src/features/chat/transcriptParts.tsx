import {McpNoticeCard, TurnClientTool, type TranscriptParts} from "@agenta/chat/transcript"

import {NextStepsBlock} from "../builder-page/NextStepsBlock"

import {AssistantMarkdown, UserMarkdown} from "./AssistantMarkdown"
import {ChildSessionLink} from "./ChildSessionLink"
import {SavedAgentChanges} from "./SavedAgentChanges"
import {TurnRunFailure} from "./TurnRunFailure"

/** What /m draws inside a transcript turn. Module scope: the turns keep one identity. */
export const TRANSCRIPT_PARTS: TranscriptParts = {
    Answer: AssistantMarkdown,
    UserText: UserMarkdown,
    RunFailure: TurnRunFailure,
    AgentChanges: SavedAgentChanges,
    ClientTool: TurnClientTool,
    McpNotice: McpNoticeCard,
    SessionLink: ChildSessionLink,
    NextSteps: NextStepsBlock,
}
