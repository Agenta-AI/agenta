import {useMemo} from "react"

import {builderAgentRevisionIdQueryAtom, workflowMolecule} from "@agenta/entities/workflow"
import {rowsFromPages, useSessionList} from "@agenta/sessions/state"
import {firstReadFailed} from "@agenta/shared/utils"
import {useAtomValue} from "jotai"

const NO_EXPANSIONS = [] as const

/**
 * The person's builder chats, newest activity first: the sessions of the builder agent
 * (`__ag__builder`), from the existing session query. `search` narrows them by title on the
 * server, so it searches every chat, not only the loaded pages.
 */
export const useBuilderChats = (search = "") => {
    const builder = useAtomValue(builderAgentRevisionIdQueryAtom)
    const revisionId = builder.data ?? ""
    const builderWorkflowId =
        useAtomValue(workflowMolecule.selectors.workflowId(revisionId)) || null
    const revision = useAtomValue(workflowMolecule.atoms.query(revisionId))
    const list = useSessionList({
        agentId: builderWorkflowId,
        originPolicy: "all",
        search,
        expansions: NO_EXPANSIONS,
        enabled: Boolean(builderWorkflowId),
    })
    const pages = list.data?.pages
    const rows = useMemo(() => rowsFromPages(pages), [pages])
    // No Builder in the project: nothing to wait for, so the list is empty.
    const finding =
        builder.isPending || (Boolean(revisionId) && !builderWorkflowId && revision.isPending)
    const revisionFailed = Boolean(revisionId) && !builderWorkflowId && revision.isError
    const failed =
        firstReadFailed(builder) ||
        revisionFailed ||
        list.isError ||
        firstReadFailed(list) ||
        Boolean(pages?.some((page) => page === null))
    return {
        rows,
        builderWorkflowId,
        pending: !failed && (finding || (Boolean(builderWorkflowId) && list.isPending)),
        /** The rows are the previous search's, kept on screen while this one loads. */
        stale: list.isPlaceholderData,
        failed,
        retrying: builder.isFetching || revision.isFetching || list.isFetching,
        retry: () =>
            void (firstReadFailed(builder)
                ? builder.refetch()
                : revisionFailed
                  ? revision.refetch()
                  : list.refetch()),
        loadingMore: list.isFetchingNextPage,
        loadMore: () => {
            if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage()
        },
    }
}
