import {AgentCredentialsError} from "@agenta/entities/workflow"
import {createT} from "@agenta/i18n"
import agentSecretsCatalog from "@agenta/i18n/catalogs/entityUi.agentSecrets"
import {serverErrorMessage} from "@agenta/shared/utils"

const tNow = createT(agentSecretsCatalog)

/** What a failed save of the secret attachments says, or null when only the caller's words are left. */
export const credentialsErrorText = (cause: unknown): string | null => {
    if (!(cause instanceof AgentCredentialsError)) return serverErrorMessage(cause)
    switch (cause.problem) {
        case "not-saved":
            return tNow("entityUi.agentSecrets.saveAgentFirst")
        case "unsaved-changes":
            return tNow("entityUi.agentSecrets.saveOrDiscardFirst")
        case "conflict":
            return tNow("entityUi.agentSecrets.changedElsewhere")
    }
}
