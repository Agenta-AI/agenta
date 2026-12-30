import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import publishCatalog from "@agenta/i18n/catalogs/publish"
import {SINGLE_ATTEMPT} from "@agenta/shared/utils"
import {LoadErrorBanner} from "@agenta/ui/composed"
import {Button, SkeletonBlock} from "@agenta/ui/ui"
import {CheckIcon} from "@phosphor-icons/react"
import {useQuery} from "@tanstack/react-query"

import {CodeBlock} from "../channels/CodeBlock"
import {useCopied} from "../channels/CopyField"

import {embedAssistantPrompt, fetchEmbedSnippet, type EmbedClient} from "./embedApi"

/** The code to paste into the website, and a prompt that asks a coding assistant to do it. */
export const EmbedSnippet = ({
    client,
    projectId,
    connectionId,
    restricted,
}: {
    client: EmbedClient
    projectId: string
    connectionId: string
    restricted: boolean
}) => {
    const t = useT(commonCatalog, publishCatalog)
    const prompt = useCopied()
    const snippet = useQuery({
        queryKey: ["channels", "embed-snippet", projectId, connectionId],
        queryFn: () =>
            fetchEmbedSnippet(
                client,
                {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT},
                connectionId,
            ),
        refetchOnWindowFocus: false,
    })
    const code = snippet.data
    if (!code && snippet.isError)
        return (
            <LoadErrorBanner
                tone="warning"
                text={t("publish.loadSnippetError")}
                retrying={snippet.isFetching}
                onRetry={() => void snippet.refetch()}
            />
        )
    return (
        <>
            {code ? (
                <div className="ag-pane-swap">
                    <CodeBlock
                        label="embed.html"
                        code={code}
                        maxHeightClass="max-h-80"
                        actions={
                            <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => void prompt.copy(embedAssistantPrompt(code))}
                                data-testid="agent-embed-copy-prompt"
                            >
                                {prompt.copied ? (
                                    <CheckIcon aria-hidden data-icon="inline-start" />
                                ) : null}
                                <span aria-live="polite">
                                    {prompt.copied ? t("common.copied") : t("publish.copyPrompt")}
                                </span>
                            </Button>
                        }
                        data-testid="agent-embed-snippet"
                    />
                </div>
            ) : (
                <SnippetSkeleton label={t("common.loading")} />
            )}
            <p
                className="m-0 text-meta font-normal text-muted-foreground"
                data-testid="agent-embed-snippet-hint"
            >
                {restricted ? t("publish.pasteRestricted") : t("publish.pasteAny")}
            </p>
        </>
    )
}

const SnippetSkeleton = ({label}: {label: string}) => (
    <div
        role="status"
        aria-busy
        aria-label={label}
        className="flex h-40 flex-col overflow-hidden rounded-md border border-solid border-border"
    >
        <div className="h-9 shrink-0 border-0 border-b border-solid border-border" />
        <div className="flex flex-col gap-2 p-3">
            <SkeletonBlock className="h-2.5 w-11/12" />
            <SkeletonBlock className="h-2.5 w-4/5" />
        </div>
    </div>
)
