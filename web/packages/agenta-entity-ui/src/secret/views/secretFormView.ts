import {createElement} from "react"

import {toEnvVarName} from "@agenta/shared/utils"
import {defineView} from "@agenta/ui/view-stack"

import {lazyView} from "../../DrillInView/SchemaControls/agentTemplate/views/lazyView"
import type {SavedSecret} from "../SecretForm"

import {SecretFormLoading} from "./SecretFormLoading"

export interface SecretFormViewParams {
    /** The name the form opens with; the slug follows it. */
    name?: string
    /** The value the form opens with, for a caller that built it. */
    value?: string
}

/** The name of a secret an MCP server needs: `<SERVER>_API_KEY`, else the header's name. */
export const mcpSecretName = ({
    serverName,
    headerName,
    use,
}: {
    serverName?: string
    headerName?: string
    use: "key" | "oauth_client"
}): string => {
    const server = toEnvVarName(serverName ?? "")
    if (!server) return toEnvVarName(headerName ?? "")
    return `${server}_${use === "key" ? "API_KEY" : "OAUTH_CLIENT_SECRET"}`
}

/** "New secret": saves a project secret and hands it back to the view that opened it. */
export const secretFormView = defineView<SecretFormViewParams, SavedSecret>({
    id: "secret.form",
    apply: "on_save",
    keepsParents: true,
    Component: lazyView(() => import("./SecretFormViewBody"), createElement(SecretFormLoading)),
})
