import {useCallback, useState} from "react"

import {uploadAttachment} from "@agenta/chat/assets"
import {
    agentTemplateByKey,
    agentTemplatesAtom,
    invalidateWorkflowsListCache,
    type AgentTemplateSource,
} from "@agenta/entities/workflow"
import {useCreateAgent, type CreatedAgent} from "@agenta/home-ui"
import {createT} from "@agenta/i18n"
import agentsNewAgentErrors from "@agenta/i18n/catalogs/agents.newAgentErrors"
import {projectIdAtom} from "@agenta/shared/state"
import {extractApiErrorMessage} from "@agenta/shared/utils"
import type {FileUIPart} from "ai"
import {useAtomValue} from "jotai"
import {useRouter} from "next/router"

import {captureIntent} from "@/features/analytics/client"
import {newId} from "@/lib/ids"

import {useOpenBuilderWithMessage} from "../builder/openBuilderWithMessage"
import {withContextLine} from "../builder/pageContext"

import {isSeededCreate} from "./agentHandoff"

/**
 * Every creation entry of this app opens the builder (design D12). A blank create opens a new
 * builder chat and creates nothing. A typed request creates nothing either: it becomes the first
 * message of a new builder chat. A template or a package creates the agent only (`createOnly`),
 * then opens the builder on it with the setup message the load composed. One hook, so every
 * entry runs the same hand-off.
 */
const tNow = createT(agentsNewAgentErrors)

export const useNewAgentAction = (base: string) => {
    const router = useRouter()
    const [creating, setCreating] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const createAgent = useCreateAgent({onError: setError})
    const openBuilder = useOpenBuilderWithMessage(base)
    // The fetched catalogue, read at call time — a key is only ever resolved against what loaded.
    const templates = useAtomValue(agentTemplatesAtom)
    const projectId = useAtomValue(projectIdAtom)

    /** The builder page with a new chat for a new agent; nothing is created. */
    const openNewBuilderChat = useCallback(
        () => router.push(`${base}/builder?new=agent`).catch(() => false),
        [base, router],
    )

    const run = useCallback(
        async (params?: {
            name?: string
            seedMessage?: string
            /**
             * A session id the caller already minted, because it needed a stable scope to stage
             * attachments against. It becomes the builder chat, so the staged files travel with
             * the first message.
             */
            sessionId?: string
            seedParts?: FileUIPart[]
            templateKey?: string
            /** A template package from outside the catalog (an upload or a GitHub repository). */
            source?: AgentTemplateSource
            /**
             * Load the template over THIS already-minted ephemeral instead of minting a fresh one
             * (onboarding configures the agent before it exists, see `useEphemeralAgent`).
             */
            entityId?: string
            /** Fires once a template or package created the agent, before the hand-off. */
            onCreated?: (agent: CreatedAgent) => void
            /** Fires once the first builder message waits, before the navigation to the builder. */
            onHandedOff?: () => void
        }): Promise<boolean> => {
            if (creating) return false
            const template = params?.templateKey
                ? agentTemplateByKey(templates, params.templateKey)
                : undefined
            // A template create whose key the catalogue cannot resolve (not loaded, or gone) must
            // not fall through to a typed request under the template's name.
            if (params?.templateKey && !template) {
                setError(tNow("agents.newAgentErrors.templateRetry"))
                return false
            }
            const seed = params?.seedMessage?.trim() ?? ""
            const seedParts = params?.seedParts
            const loads = Boolean(template || params?.source)
            if (!loads && !isSeededCreate({seed, partCount: seedParts?.length ?? 0})) {
                return openNewBuilderChat()
            }
            setCreating(true)
            setError(null)
            const chatId = params?.sessionId ?? newId()
            const fail = () => {
                setError(tNow("agents.newAgentErrors.openFailed"))
                setCreating(false)
                return false
            }

            if (!loads) {
                params?.onHandedOff?.()
                return (await openBuilder({chatId, text: seed, parts: seedParts})) || fail()
            }

            // Create only: the builder, not a first session, finishes the setup. The staged files
            // go with the builder message, so the load carries none.
            const created = await createAgent({
                name: params?.name,
                entityId: params?.entityId,
                template,
                source: params?.source,
                initialMessage: params?.seedMessage,
                createOnly: true,
            })
            if (!created) {
                setCreating(false)
                return false
            }
            params?.onCreated?.(created)
            const message = created.firstMessage
            if (!message) return fail()
            const agent = {id: created.appId, name: created.name}
            params?.onHandedOff?.()
            const navigated = await openBuilder({
                chatId,
                text: message.displayContent,
                executionText: withContextLine(
                    {subject: {kind: "agent", ...agent}, agent, has_unsaved_draft: false},
                    message.content,
                ),
                parts: seedParts,
                agent,
            })
            // AFTER the navigation, deliberately: Home's first-run surface flips to the overview
            // the moment the agents list refetches, which raced the hand-off.
            void invalidateWorkflowsListCache()
            return navigated || fail()
        },
        [createAgent, creating, openBuilder, openNewBuilderChat, templates],
    )

    const create = useCallback(() => {
        captureIntent({source: "skipped"})
        void openNewBuilderChat()
    }, [openNewBuilderChat])

    /** A template pick creates the agent and opens the builder on it. */
    const createFromTemplate = useCallback(
        (templateKey: string) => {
            const template = agentTemplateByKey(templates, templateKey)
            if (!template) return
            captureIntent({
                source: "template",
                properties: {
                    template: template.name,
                    templateId: template.key,
                    templateCategory: template.category,
                },
                intentValue: template.category || template.name,
            })
            void run({name: template.name, templateKey})
        },
        [run, templates],
    )

    /**
     * A typed request: what the user typed is the builder's first message, and the builder
     * creates the agent. With a template, the template loads and the typed text is its message.
     */
    const createFromPrompt = useCallback(
        (input: {
            text: string
            /** A template pick carries the template's name; a plain description carries none. */
            name?: string
            /** And its key, so the create loads the template's package. */
            templateKey?: string
            sessionId?: string
            parts?: FileUIPart[]
            entityId?: string
            onCreated?: (agent: CreatedAgent) => void
            onHandedOff?: () => void
        }) =>
            run({
                name: input.name,
                templateKey: input.templateKey,
                seedMessage: input.text,
                sessionId: input.sessionId,
                seedParts: input.parts,
                entityId: input.entityId,
                onCreated: input.onCreated,
                onHandedOff: input.onHandedOff,
            }),
        [run],
    )

    /** Load an uploaded or GitHub template package, then open the builder on it. */
    const createFromSource = useCallback(
        (source: AgentTemplateSource) =>
            run({source, seedMessage: "Set up this agent from its template."}),
        [run],
    )

    /** Stage a template .zip in a fresh scope (the agent does not exist yet), then load it. */
    const createFromUpload = useCallback(
        async (file: File) => {
            if (!projectId) return false
            const stagingSessionId = newId()
            setCreating(true)
            setError(null)
            try {
                const {attachment} = await uploadAttachment({
                    file,
                    sessionId: stagingSessionId,
                    projectId,
                    idempotencyKey: newId(),
                })
                setCreating(false)
                return await createFromSource({
                    kind: "upload",
                    staging_session_id: stagingSessionId,
                    attachment_id: attachment.attachment_id,
                })
            } catch (err) {
                setError(extractApiErrorMessage(err))
                setCreating(false)
                return false
            }
        },
        [createFromSource, projectId],
    )

    return {
        create,
        createFromTemplate,
        createFromPrompt,
        createFromSource,
        createFromUpload,
        creating,
        error,
    }
}
