/** The rule of an MCP server's account part, pure so its test and the block share it. */
import {USER_ACCOUNT_SOURCE, type AccountSource} from "@agenta/entities/accountChoice"

/** Why "Only me" cannot be picked; null when it can, or when it is what was saved. */
export const mcpPersonalBlock = ({
    source,
    personalAccounts,
    authMode,
}: {
    source: AccountSource
    personalAccounts: boolean
    /** Absent while the server is not known. */
    authMode: string | undefined
}): "personal_off" | "no_sign_in" | null => {
    if (source === USER_ACCOUNT_SOURCE) return null
    if (!personalAccounts) return "personal_off"
    return authMode === undefined || authMode === "none" ? "no_sign_in" : null
}
