import type {UIMessage} from "ai"

import {getPendingConnectInteractions} from "./connectInteractions"
import {getPendingElicitationInteractions} from "./elicitationInteractions"
import {getPendingSecretInteractions} from "./secretInteractions"

/** The run stands still until someone connects an app, adds a secret or answers a question. */
export const hasOpenRequest = (messages: UIMessage[]): boolean =>
    getPendingConnectInteractions(messages).length > 0 ||
    getPendingSecretInteractions(messages).length > 0 ||
    getPendingElicitationInteractions(messages).length > 0
