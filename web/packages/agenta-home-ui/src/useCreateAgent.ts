import {useCallback} from "react"

import type {Visibility} from "@agenta/entities/sharing"
import {
    createEphemeralAppFromTemplate,
    loadAgentTemplateFromEphemeralAtom,
    type AgentStarterTemplate,
    type AgentTemplateSource,
} from "@agenta/entities/workflow"
import {createT} from "@agenta/i18n"
import createAgentCatalog from "@agenta/i18n/catalogs/home.createAgent"
import {extractApiErrorMessage} from "@agenta/shared/utils"
import {useSetAtom} from "jotai"

export interface CreatedAgent {
    appId: string
    revisionId: string
    name: string
    replayed?: boolean
    /** The builder's first message about the new agent, composed by the load. */
    firstMessage?: {content: string; displayContent: string}
}

export interface CreateAgentParams {
    /** Agent name; defaults to the ephemeral factory's own. */
    name?: string
    /**
     * Load over THIS existing ephemeral (`local-*`) instead of minting a fresh one. Used by
     * onboarding, which already minted the ephemeral to render the shell.
     */
    entityId?: string
    /** A catalog template, or `source` for a package from outside the catalog. */
    template?: AgentStarterTemplate
    /** A package from outside the catalog (an upload or a GitHub repository). */
    source?: AgentTemplateSource
    /** The host's current template prompt, including any edits made before creation. */
    initialMessage?: string
    /** Who sees the new agent. Omitted, the server keeps its default. */
    visibility?: Visibility
}

export interface UseCreateAgentOptions {
    /** Surface the failure however the host does (antd message, a toast, an inline error). */
    onError?: (message: string) => void
}

/**
 * Load a template package into a new agent and hand back the real ids. The load creates the
 * agent only; the builder finishes its setup with the first message the load composed. What
 * happens NEXT (refreshing a roster cache, where to navigate) is the host's.
 *
 * A re-entry latch protects every caller from a rapid double-click creating two agents; the
 * UI-level disabled/loading guards don't cover every path. It is MODULE-scoped on purpose: a ref
 * would only latch one component, and the double create this guards against is two surfaces
 * firing at once as much as one button pressed twice.
 */
let creating = false

const tNow = createT(createAgentCatalog)

export const useCreateAgent = ({onError}: UseCreateAgentOptions = {}) => {
    const loadTemplateFromEphemeral = useSetAtom(loadAgentTemplateFromEphemeralAtom)

    return useCallback(
        async ({
            name,
            entityId,
            template,
            source,
            initialMessage,
            visibility,
        }: CreateAgentParams): Promise<CreatedAgent | null> => {
            if (creating) return null
            creating = true
            try {
                const ephemeralId =
                    entityId ??
                    (await createEphemeralAppFromTemplate({
                        type: "agent",
                        defaultName: name?.trim() || "New agent",
                    }))
                if (!ephemeralId) {
                    onError?.(tNow("home.createAgent.startFailed"))
                    return null
                }

                const result = await loadTemplateFromEphemeral({
                    revisionId: ephemeralId,
                    template,
                    source,
                    initialMessage,
                    visibility,
                })
                const firstMessage = result.first_message
                return {
                    appId: result.workflow_id,
                    revisionId: result.revision_id,
                    // A package from outside the catalog names itself; its slug is the closest
                    // name the answer carries.
                    name: name?.trim() || result.workflow_slug,
                    replayed: result.replayed,
                    ...(firstMessage
                        ? {
                              firstMessage: {
                                  content: firstMessage.content,
                                  displayContent: firstMessage.display_content,
                              },
                          }
                        : {}),
                }
            } catch (error) {
                onError?.(extractApiErrorMessage(error))
                return null
            } finally {
                creating = false
            }
        },
        [loadTemplateFromEphemeral, onError],
    )
}
