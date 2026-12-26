import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import publishCatalog from "@agenta/i18n/catalogs/publish"
import {firstReadFailed, SINGLE_ATTEMPT} from "@agenta/shared/utils"
import {EmptyState, LoadingButton} from "@agenta/ui/composed"
import {Alert, Button, SkeletonBlock} from "@agenta/ui/ui"
import {CaretRight, ChatCircleText} from "@phosphor-icons/react"
import {useMutation, useQuery, useQueryClient} from "@tanstack/react-query"

import type {EmbedViewProps} from "../channels/useChannelPanel"

import {createEmbed, listAgentEmbeds, parseOrigins, type EmbedClient} from "./embedApi"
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

/** The agent's embeds, read once for every surface that names them. */
export const useAgentEmbeds = ({
    client,
    projectId,
    agentId,
}: Pick<AgentEmbedPanelProps, "client" | "projectId" | "agentId">) => {
    const scope = {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT}
    const queryKey = ["channels", "embeds", projectId, agentId]
    const embeds = useQuery({
        queryKey,
        queryFn: () => listAgentEmbeds(client, scope, agentId),
        refetchOnWindowFocus: false,
    })
    return {embeds, queryKey, scope}
}

/** Publish > Embed: the agent's embeds and "Create embed", or one embed's settings. */
export const AgentEmbedPanel = (props: AgentEmbedPanelProps) => {
    const {client, projectId, agentId, agentName, connectionId, onOpen} = props
    const t = useT(commonCatalog, publishCatalog)
    const queryClient = useQueryClient()
    const {embeds, queryKey, scope} = useAgentEmbeds({client, projectId, agentId})

    // A new embed is named after the agent and open to any site; the owner edits it in its settings.
    const create = useMutation({
        mutationFn: () => createEmbed(client, scope, agentId, agentName ?? ""),
        onSuccess: async (id) => {
            await queryClient.invalidateQueries({queryKey})
            onOpen(id)
        },
    })

    if (embeds.isPending && !firstReadFailed(embeds)) {
        return (
            <div className="flex flex-col gap-2.5" data-testid="agent-embed-loading">
                <SkeletonBlock active className="h-13 w-full rounded-lg" />
                <SkeletonBlock active className="h-13 w-full rounded-lg" />
            </div>
        )
    }
    // A failed refresh keeps the cached list, so an open form keeps its edits.
    if (!embeds.data) {
        return (
            <div className="flex flex-col items-start gap-2.5">
                <Alert
                    type="error"
                    showIcon
                    message={embeds.error?.message ?? t("publish.loadEmbedsError")}
                    className="w-full"
                />
                <Button
                    variant="outline"
                    size="sm"
                    disabled={embeds.isFetching}
                    onClick={() => void embeds.refetch()}
                >
                    {embeds.isFetching ? t("common.retrying") : t("common.tryAgain")}
                </Button>
            </div>
        )
    }

    if (connectionId) {
        const embed = embeds.data.find((candidate) => candidate.id === connectionId)
        if (!embed) {
            return <Alert type="error" showIcon message={t("publish.embedMissing")} />
        }
        return <EmbedSettingsForm key={embed.id} {...props} embed={embed} queryKey={queryKey} />
    }

    const createButton = (
        <LoadingButton
            loading={create.isPending}
            onClick={() => create.mutate()}
            data-testid="agent-embed-create"
        >
            {t("publish.createEmbed")}
        </LoadingButton>
    )
    const createError = create.error ? (
        <Alert type="error" showIcon message={create.error.message} />
    ) : null

    if (!embeds.data.length) {
        return (
            <div className="flex min-w-0 flex-col gap-3" data-testid="agent-embed-panel">
                <EmptyState
                    image={<ChatCircleText size={24} />}
                    title={t("publish.noEmbedsTitle")}
                    description={t("publish.embedsDescription")}
                >
                    {createButton}
                </EmptyState>
                {createError}
            </div>
        )
    }

    return (
        <div className="flex min-w-0 flex-col gap-3" data-testid="agent-embed-panel">
            <div className="flex items-center justify-between gap-3">
                <span className="text-label text-muted-foreground">
                    {t("publish.embedsDescription")}
                </span>
                {createButton}
            </div>
            {createError}
            <div className="flex flex-col gap-2">
                {embeds.data.map((embed) => (
                    <Button
                        key={embed.id}
                        variant="ghost"
                        onClick={() => onOpen(embed.id)}
                        className="h-auto w-full justify-start gap-3 py-2.5 pl-3 pr-2.5 text-left"
                        data-testid={`agent-embed-${embed.id}`}
                    >
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="truncate text-label text-foreground">
                                {embed.name || t("publish.embed")}
                            </span>
                            <span className="truncate text-label text-muted-foreground">
                                {embed.restricted
                                    ? parseOrigins(embed.origins).origins.join(", ")
                                    : t("publish.anyWebsite")}
                            </span>
                        </span>
                        <CaretRight size={12} className="flex-none text-muted-foreground" />
                    </Button>
                ))}
            </div>
        </div>
    )
}
