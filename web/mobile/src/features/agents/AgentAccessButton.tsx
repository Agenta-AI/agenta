import {agentWorkflowsListQueryStateAtom} from "@agenta/entities/workflow"
import {AgentAccessControl} from "@agenta/entity-ui/sharing"
import {useT} from "@agenta/i18n"
import sharingCatalog from "@agenta/i18n/catalogs/entityUi.sharing"
import {lazyPaneContent} from "@agenta/ui/pane"
import {SkeletonBlock} from "@agenta/ui/ui"
import {useAtomValue} from "jotai"

import type {AgentAccessReaderProps} from "./AgentAccessReader"

const ReaderLoading = () => {
    const t = useT(sharingCatalog)
    return (
        <div
            role="status"
            aria-busy
            aria-label={t("entityUi.sharing.loading")}
            className="flex flex-col gap-2"
        >
            <SkeletonBlock className="h-3" />
            <SkeletonBlock className="h-3 w-3/5" />
        </div>
    )
}

/** Loaded on the first open: it reads the agent's channels, whose code is large. */
const AgentAccessReader = lazyPaneContent<AgentAccessReaderProps>({
    load: () => import("./AgentAccessReader").then((m) => m.AgentAccessReader),
    Loading: ReaderLoading,
    useFailedTitle: () => useT(sharingCatalog)("entityUi.sharing.loadError"),
})

/** The header's Private, Shared or Access button of one agent. */
export const AgentAccessButton = ({
    iconOnly,
    ...props
}: Omit<AgentAccessReaderProps, "children"> & {iconOnly?: boolean}) => {
    const agents = useAtomValue(agentWorkflowsListQueryStateAtom)
    const row = agents.data?.find((agent) => agent.id === props.agentId)
    const status = row ? (row.access?.visibility ?? "project") : agents.isPending ? null : "unknown"
    return (
        <AgentAccessControl
            status={status}
            iconOnly={iconOnly}
            read={(render) => <AgentAccessReader {...props}>{render}</AgentAccessReader>}
        />
    )
}
