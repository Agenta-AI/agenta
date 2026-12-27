import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import publishCatalog from "@agenta/i18n/catalogs/publish"
import {firstReadFailed, SINGLE_ATTEMPT} from "@agenta/shared/utils"
import {
    EmptyBlock,
    EmptyRow,
    ErrorBlock,
    FieldSkeleton,
    IconTile,
    ListGroup,
    ListGroupSkeleton,
    ListRow,
    type ListRowEnd,
} from "@agenta/ui/composed"
import {usePaneToast} from "@agenta/ui/pane"
import {ArrowLeftIcon, BrowserIcon, PlusIcon} from "@phosphor-icons/react"
import {useMutation, useQuery, useQueryClient, type QueryKey} from "@tanstack/react-query"

import type {EmbedViewProps} from "../channels/useChannelPanel"
import {useChannelViewChrome} from "../channels/viewChrome"

import {createEmbed, listAgentEmbeds, parseOrigins, type Embed, type EmbedClient} from "./embedApi"
import {EmbedSettingsForm} from "./EmbedSettingsForm"

export interface AgentEmbedPanelProps extends EmbedViewProps {
    /** The host's generated channels client (`getChannelsClient()`). */
    client: EmbedClient
    projectId: string
    agentId: string
    agentName?: string
    /** The widget page for a public embed id, for the preview. */
    widgetUrl: (embedId: string) => string
}

const CREATE_TOAST = "agent-embed-create"

const scopeOf = (projectId: string) => ({queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT})

/** The agent's embeds, read once for every surface that names them. */
export const useAgentEmbeds = ({
    client,
    projectId,
    agentId,
}: Pick<AgentEmbedPanelProps, "client" | "projectId" | "agentId">) => {
    const queryKey = ["channels", "embeds", projectId, agentId]
    const embeds = useQuery({
        queryKey,
        queryFn: () => listAgentEmbeds(client, scopeOf(projectId), agentId),
        refetchOnWindowFocus: false,
    })
    return {embeds, queryKey}
}

/** Channels > Embed: the agent's embeds and "Create embed", or one embed's settings. */
export const AgentEmbedPanel = (props: AgentEmbedPanelProps) => {
    const {client, projectId, agentId, agentName, connectionId, widgetUrl, onOpen, onBack} = props
    const t = useT(publishCatalog)
    const {embeds, queryKey} = useAgentEmbeds({client, projectId, agentId})

    // A failed refresh keeps the cached list, so an open form keeps its edits.
    if (!embeds.data)
        return embeds.isPending && !firstReadFailed(embeds) ? (
            <EmbedLoading label={t("publish.loading")} settings={connectionId !== null} />
        ) : (
            <ErrorBlock
                title={t("publish.loadEmbedsError")}
                retrying={embeds.isFetching}
                onRetry={() => void embeds.refetch()}
            />
        )

    if (connectionId === null)
        return (
            <EmbedList
                embeds={embeds.data}
                queryKey={queryKey}
                create={() => createEmbed(client, scopeOf(projectId), agentId, agentName ?? "")}
                onOpen={onOpen}
            />
        )
    const embed = embeds.data.find((candidate) => candidate.id === connectionId)
    return embed ? (
        <EmbedSettingsForm
            key={embed.id}
            client={client}
            projectId={projectId}
            embed={embed}
            queryKey={queryKey}
            widgetUrl={widgetUrl}
            onBack={onBack}
        />
    ) : (
        <EmbedGone onBack={onBack} />
    )
}

const EmbedLoading = ({label, settings}: {label: string; settings: boolean}) => {
    useChannelViewChrome(settings ? {title: null} : {})
    const shape: ReactNode = settings ? (
        <>
            <FieldSkeleton />
            <ListGroupSkeleton rows={4} />
        </>
    ) : (
        <ListGroupSkeleton rows={2} />
    )
    return (
        <div
            role="status"
            aria-busy
            aria-label={label}
            className="flex flex-col gap-4"
            data-testid="agent-embed-loading"
        >
            {shape}
        </div>
    )
}

const EmbedGone = ({onBack}: {onBack: () => void}) => {
    const t = useT(commonCatalog, publishCatalog)
    return (
        <EmptyBlock
            icon={<BrowserIcon />}
            title={t("publish.embedMissing")}
            action={{label: t("common.back"), icon: <ArrowLeftIcon />, onSelect: onBack}}
        />
    )
}

const EmbedList = ({
    embeds,
    queryKey,
    create,
    onOpen,
}: {
    embeds: Embed[]
    queryKey: QueryKey
    /** Resolves to the new embed's id. */
    create: () => Promise<string>
    onOpen: (connectionId: string) => void
}) => {
    const t = useT(commonCatalog, publishCatalog)
    const toast = usePaneToast("agent-embeds")
    const queryClient = useQueryClient()
    // A new embed is named after the agent and open to any site; the owner edits it in its settings.
    const creation = useMutation({
        mutationFn: create,
        onMutate: () => toast.dismiss(CREATE_TOAST),
        onSuccess: async (id) => {
            await queryClient.invalidateQueries({queryKey})
            onOpen(id)
        },
        onError: (error) =>
            toast.show({
                id: CREATE_TOAST,
                kind: "error",
                text: error.message,
                pinned: true,
                action: {label: t("common.retry"), onSelect: () => creation.mutate()},
            }),
    })
    useChannelViewChrome({
        actions: [
            {
                key: "create",
                label: t("publish.createEmbed"),
                icon: <PlusIcon aria-hidden />,
                display: "button",
                busy: creation.isPending,
                onSelect: () => creation.mutate(),
            },
        ],
    })
    return (
        <div className="flex min-w-0 flex-col gap-4" data-testid="agent-embed-panel">
            {embeds.length ? (
                <p className="m-0 text-label font-normal text-muted-foreground">
                    {t("publish.embedsDescription")}
                </p>
            ) : null}
            <ListGroup aria-label={t("publish.embed")} foldKey="embeds">
                {embeds.length ? (
                    embeds.map((embed) => (
                        <ListRow
                            key={embed.id}
                            focusKey={embed.id}
                            mark={
                                <IconTile>
                                    <BrowserIcon />
                                </IconTile>
                            }
                            title={embed.name || t("publish.embed")}
                            end={endOf(embed, t("publish.anyWebsite"))}
                            onPick={() => onOpen(embed.id)}
                        />
                    ))
                ) : (
                    <EmptyRow key="empty" icon={<BrowserIcon />}>
                        {t("publish.noEmbeds")}
                    </EmptyRow>
                )}
            </ListGroup>
        </div>
    )
}

/** Where the embed shows. A restricted one with no readable domain says nothing. */
const endOf = ({restricted, origins}: Embed, anyWebsite: string): ListRowEnd | undefined => {
    const domains = parseOrigins(origins).origins.map((origin) =>
        origin.replace(/^https?:\/\//, ""),
    )
    const text = restricted ? domains.join(", ") : anyWebsite
    return text ? {kind: "value", text} : undefined
}
