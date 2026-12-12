import {
    retrievedWorkflowRevisionFamilyKey,
    retrievedWorkflowRevisionQueryAtomFamily,
    retrievedWorkflowRevisionQueryKey,
} from "@agenta/entities/workflow"
import type {AgentSecretRequestSeed, SecretOwner} from "@agenta/entity-ui/secret"
import {createT, useT} from "@agenta/i18n"
import secretDockCatalog from "@agenta/i18n/catalogs/chat.secretDock"
import {getHostQueryClient} from "@agenta/shared/api/hostQueryClient"
import {projectIdAtom} from "@agenta/shared/state"
import {isValidUUID} from "@agenta/shared/utils"
import {DockBanner} from "@agenta/ui/dock"
import {useAtomValue} from "jotai"

import type {ClientToolOutputHandler} from "../../clientTools/ClientToolPart"
import type {ClientToolMeta} from "../../skin"
import {DockShell} from "../DockShell"
import type {DockAccess} from "../types"

import {EndedSecretDock, SecretDockSkeleton, SecretMark, useSkipAction} from "./parts"
import {SecretDockBody} from "./SecretDockBody"
import {parseSecretRequest} from "./secretDockState"

export interface SecretDockProps {
    meta: ClientToolMeta
    /** The chat's settle channel; resolving `false` means the write did not land. */
    settle: ClientToolOutputHandler
    /** The chat's own agent. A request that names another agent targets that agent instead. */
    revisionId?: string
    /** Moves the chat to the agent's new version; not called for another agent's secret. */
    onAdoptRevision: (revisionId: string) => void
    /** The viewer has edit_secret. */
    canEditSecrets: boolean
    /** The agent is shared with the project: a new secret defaults to Project, else Only you. */
    agentShared: boolean
    /** Builder only: the agent that gets the secret, as the header meta "for <agent>". */
    forAgent?: string
    /** Opens the right pane at Configuration › Secrets › New with the request filled in. */
    openNewSecret: (seed: AgentSecretRequestSeed, owner: SecretOwner) => void
    access: DockAccess
}

/** The header title: the secret's label, else its variable, else "Needs a secret". */
const titleOf = (input: unknown, fallback: string) => {
    const {name, env_var} = (input ?? {}) as Record<string, unknown>
    if (typeof name === "string" && name.trim()) return name.trim()
    if (typeof env_var === "string" && env_var.trim()) return env_var.trim()
    return fallback
}

const tNow = createT(secretDockCatalog)

/** The name a secret dock shows, for its edge in the stack. */
export const secretRequestName = (meta: ClientToolMeta) =>
    titleOf(meta.input, tNow("chat.secretDock.needsSecret"))

/**
 * The dock for a parked `request_secret`: the agent asks for a value it reads as an environment
 * variable. A request that names another agent (the Builder) binds the secret to that agent.
 */
export const SecretDock = (props: SecretDockProps) => {
    const t = useT(secretDockCatalog)
    const {meta, settle, revisionId, forAgent} = props
    const request = parseSecretRequest(meta.input)
    const title = titleOf(meta.input, t("chat.secretDock.needsSecret"))
    const headerMeta = forAgent ? t("chat.secretDock.forAgent", {agent: forAgent}) : undefined

    if (!request) {
        return (
            <EndedSecretDock
                title={title}
                meta={headerMeta}
                tag={t("chat.secretDock.tagCancelled")}
                line={t("chat.secretDock.malformed")}
                outcome={t("chat.secretDock.outcomeNotAdded")}
                // Read by the agent, not shown: English, like the other tool results.
                answer={() =>
                    settle({
                        toolName: meta.toolName,
                        toolCallId: meta.toolCallId,
                        output: {
                            status: "error",
                            error: "invalid_request",
                            message: "A secret request needs name, env_var and reason.",
                        },
                    })
                }
            />
        )
    }
    if (request.agent) {
        return <OtherAgentSecretDock {...props} agentRef={request.agent} title={title} />
    }
    if (!revisionId)
        return <UnavailableSecretDock {...props} title={title} headerMeta={headerMeta} />
    return (
        <SecretDockBody
            {...props}
            revisionId={revisionId}
            request={request}
            title={title}
            headerMeta={headerMeta}
        />
    )
}

/** The setup did not load: an error banner, Try again when there is something to retry. */
const UnavailableSecretDock = ({
    meta,
    settle,
    title,
    headerMeta,
    retry,
}: SecretDockProps & {title: string; headerMeta?: string; retry?: () => void}) => {
    const t = useT(secretDockCatalog)
    const skip = useSkipAction(meta, settle)
    return (
        <DockShell
            mark={<SecretMark />}
            title={title}
            meta={headerMeta}
            banner={<DockBanner tone="error">{t("chat.secretDock.unavailable")}</DockBanner>}
            actions={[
                skip,
                ...(retry
                    ? [
                          {
                              label: t("chat.secretDock.tryAgain"),
                              role: "primary" as const,
                              onPress: retry,
                          },
                      ]
                    : []),
            ]}
        />
    )
}

/**
 * The Builder asks a secret for the agent it builds (`agent` on the request): the dock binds it to
 * that agent's latest version, never to the Builder's own. An agent the reader cannot find closes
 * the dock on its own with an error answer, so the Builder can try another name.
 */
const OtherAgentSecretDock = ({
    agentRef,
    title,
    ...props
}: SecretDockProps & {agentRef: string; title: string}) => {
    const t = useT(secretDockCatalog)
    const {meta, settle} = props
    const key = retrievedWorkflowRevisionFamilyKey({
        workflow: isValidUUID(agentRef) ? {id: agentRef} : {slug: agentRef},
    })
    const revision = useAtomValue(retrievedWorkflowRevisionQueryAtomFamily(key))
    const projectId = useAtomValue(projectIdAtom)
    const revisionId = revision.data?.workflowId ? revision.data.id : undefined
    const skip = useSkipAction(meta, settle)
    const headerMeta = t("chat.secretDock.forAgent", {agent: props.forAgent ?? agentRef})
    // Only an answer that names no agent, or a 404, says the agent does not exist; a failed read
    // leaves the call open, so the Builder is not told a false fact.
    const status = (revision.error as {statusCode?: number} | null | undefined)?.statusCode
    const missing = (revision.isSuccess && !revisionId) || status === 404
    const request = parseSecretRequest(meta.input)

    if (missing) {
        return (
            <EndedSecretDock
                title={title}
                meta={headerMeta}
                tag={t("chat.secretDock.tagNotFound")}
                line={t("chat.secretDock.agentNotFound", {agent: agentRef})}
                outcome={t("chat.secretDock.outcomeNotAdded")}
                // Read by the Builder, not shown: English, like the other tool results.
                answer={() =>
                    settle({
                        toolName: meta.toolName,
                        toolCallId: meta.toolCallId,
                        output: {
                            status: "error",
                            error: "agent_not_found",
                            agent: agentRef,
                            message: `No agent matches "${agentRef}". Use a slug or id from list_agents.`,
                        },
                    })
                }
            />
        )
    }
    if (revision.isError) {
        return (
            <UnavailableSecretDock
                {...props}
                title={title}
                headerMeta={headerMeta}
                retry={() => void revision.refetch()}
            />
        )
    }
    if (!revisionId || !request) {
        return (
            <SecretDockSkeleton
                title={title}
                meta={headerMeta}
                actions={[
                    skip,
                    {
                        label: t("chat.secretDock.save"),
                        role: "primary",
                        disabled: true,
                        onPress: () => undefined,
                    },
                ]}
            />
        )
    }
    return (
        <SecretDockBody
            {...props}
            request={request}
            title={title}
            headerMeta={props.forAgent ? headerMeta : undefined}
            revisionId={revisionId}
            // The agent's latest version moved. The next request for it must bind on the new
            // version at once, or its commit conflicts with this one.
            onAdoptRevision={(next) => {
                const queryClient = getHostQueryClient()
                const queryKey = retrievedWorkflowRevisionQueryKey(projectId, key)
                queryClient.setQueryData(queryKey, (old: typeof revision.data) =>
                    old ? {...old, id: next} : old,
                )
                void queryClient.invalidateQueries({queryKey, exact: true})
            }}
            forOtherAgent
        />
    )
}
