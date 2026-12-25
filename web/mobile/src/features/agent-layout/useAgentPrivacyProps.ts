import {useMemo, useState} from "react"

import type {Visibility} from "@agenta/entities/sharing"
import {
    agentSharingQueryAtomFamily,
    setAgentVisibilityAtom,
    sharingMemberRosterQueryAtom,
    sharingMembersQueryAtomFamily,
    takeAgentOwnershipAtom,
    transferAgentAtom,
} from "@agenta/entities/sharing"
import type {AgentPrivacyProps, AgentSharing} from "@agenta/entity-ui/sharing"
import {useT} from "@agenta/i18n"
import sharingCatalog from "@agenta/i18n/catalogs/entityUi.sharing"
import {
    sharingWriteResultFromError,
    type SharingPerson,
    type SharingWriteResult,
} from "@agenta/sessions-ui/sharing"
import {agentConnectionsOf, type ChannelConnections} from "@agenta/settings-ui"
import {useDebounceInput} from "@agenta/shared/hooks"
import {userAtom} from "@agenta/shared/state"
import {firstReadFailed} from "@agenta/shared/utils"
import type {PaneLoad} from "@agenta/ui/pane"
import {useQueryClient} from "@tanstack/react-query"
import {useAtomValue, useSetAtom} from "jotai"

import {channelPlatformLabel} from "@/lib/sharingCopy"

import {useDisclosureProviderLabel} from "../chat/useDisclosureProviderLabel"
import {useCurrentProject} from "../context/useCurrentProject"

const PLATFORMS = ["slack", "telegram", "whatsapp", "discord", "teams"] as const

/** The platforms with a connection of this agent that is still off. */
const channelsOffOf = (connections: ChannelConnections): string[] =>
    PLATFORMS.filter((platform) =>
        agentConnectionsOf(connections, platform).some((connection) => connection.agentOff),
    ).map((platform) => channelPlatformLabel[platform])

export interface AgentPrivacyOptions {
    agentId: string
    agentName: string
    workspaceId: string
    projectId: string
    /** The agent's channel apps, so the tab can say which ones are off. */
    connections: ChannelConnections
    onOpenChannels: () => void
}

/** The sharing state of the agent and the project's members, as the Access tab reads them. */
export const useAgentPrivacyProps = ({
    agentId,
    agentName,
    workspaceId,
    projectId,
    connections,
    onOpenChannels,
}: AgentPrivacyOptions): AgentPrivacyProps => {
    const t = useT(sharingCatalog)
    const project = useCurrentProject(workspaceId, projectId)
    const me = useAtomValue(userAtom)
    const queryClient = useQueryClient()
    const sharingQuery = useAtomValue(agentSharingQueryAtomFamily(agentId))
    const sharing = sharingQuery.data?.sharing
    const disclosure = sharingQuery.data?.disclosure
    const labels = useDisclosureProviderLabel(disclosure)

    const [search, setSearch] = useState("")
    const [typed, setTyped] = useDebounceInput<string>(search, setSearch, 250, "")
    const membersQuery = useAtomValue(sharingMembersQueryAtomFamily(search))
    // Every page of the project's members: the owner may be past the picker's first 50.
    const rosterQuery = useAtomValue(sharingMemberRosterQueryAtom)

    const setVisibility = useSetAtom(setAgentVisibilityAtom)
    const transfer = useSetAtom(transferAgentAtom)
    const takeOwnership = useSetAtom(takeAgentOwnershipAtom)

    const ownerId = sharing?.policy.owner_user_id ?? null
    const owner = useMemo<SharingPerson | null>(() => {
        if (!ownerId) return null
        if (me?.id === ownerId) return {user_id: me.id, email: me.email, name: me.username || null}
        return rosterQuery.data?.find((member) => member.user_id === ownerId) ?? null
    }, [rosterQuery.data, me, ownerId])

    const channelsOff = useMemo(() => channelsOffOf(connections), [connections])

    const sharingFailed = sharingQuery.isError || firstReadFailed(sharingQuery)
    // A failed re-read is a load error too: no write may act on the last state in hand.
    const load: PaneLoad<AgentSharing> =
        sharingFailed || labels.failed
            ? {
                  kind: "error",
                  title: t("entityUi.sharing.loadError"),
                  retrying: sharingQuery.isFetching,
                  onRetry: () => {
                      if (sharingFailed) void sharingQuery.refetch()
                      labels.retry()
                  },
              }
            : !sharing || labels.pending
              ? {kind: "loading"}
              : {kind: "ready", value: {state: sharing, disclosure}}

    const outcome = async (write: () => Promise<unknown>): Promise<SharingWriteResult> => {
        try {
            await write()
            // The archived-agents list is this app's own query, so it re-reads here.
            void queryClient.invalidateQueries({
                queryKey: ["agent-workflows", "archived", projectId],
            })
            return "ok"
        } catch (error) {
            return sharingWriteResultFromError(error)
        }
    }

    return {
        agentId,
        agentName,
        projectName: project?.project_name ?? "",
        load,
        providerLabel: labels.label,
        owner,
        channelsOff,
        onOpenChannels,
        members: {
            list: membersQuery.data?.members ?? [],
            search: typed,
            onSearch: setTyped,
            status:
                membersQuery.isError || firstReadFailed(membersQuery)
                    ? "failed"
                    : membersQuery.isPending
                      ? "loading"
                      : "ready",
            retrying: membersQuery.isFetching,
            onRetry: () => void membersQuery.refetch(),
        },
        onSetVisibility: (visibility: Visibility) =>
            outcome(() => setVisibility({workflowId: agentId, visibility})),
        onTransfer: (userId: string) => outcome(() => transfer({workflowId: agentId, userId})),
        onTakeOwnership: () => outcome(() => takeOwnership({workflowId: agentId})),
        onReload: () => void sharingQuery.refetch(),
    }
}
