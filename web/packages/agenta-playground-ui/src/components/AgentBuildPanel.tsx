import {memo} from "react"

import {workflowMolecule} from "@agenta/entities/workflow"
import {
    AgentConfigSkeleton,
    FieldsDetectionProvider,
    PlaygroundConfigSection,
} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import agentTemplateCatalog from "@agenta/i18n/catalogs/entityUi.agentTemplate"
import {hasPendingHydrationAtomFamily} from "@agenta/playground"
import {EmptyBlock, ErrorBlock} from "@agenta/ui/composed"
import {SlidersHorizontalIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

const NothingSetUp = () => {
    const t = useT(agentTemplateCatalog)
    return (
        <EmptyBlock
            icon={<SlidersHorizontalIcon />}
            title={t("entityUi.agentTemplate.nothingSetUp")}
            description={t("entityUi.agentTemplate.nothingSetUpBody")}
        />
    )
}

// Stable: a new element on each render would defeat memo(PlaygroundConfigSection).
const FALLBACKS = {loading: <AgentConfigSkeleton />, empty: <NothingSetUp />}
const NO_FIELDS = {}

/** The sections of an agent's configuration. The host gives the scroll and the inset. */
export const AgentBuildPanel = memo(
    ({
        revisionId,
        disabled,
    }: {
        revisionId: string
        /** The reader may not edit this agent. */
        disabled?: boolean
    }) => {
        const t = useT(agentTemplateCatalog)
        const hydrating = useAtomValue(hasPendingHydrationAtomFamily(revisionId))
        // Without the schema only the sections that need none would show, as if the agent were empty.
        const schema = useAtomValue(workflowMolecule.selectors.parametersSchemaRead(revisionId))
        if (schema.kind === "failed")
            return (
                <ErrorBlock
                    title={t("entityUi.agentTemplate.couldNotLoadAgent")}
                    onRetry={schema.onRetry}
                    retrying={schema.retrying}
                />
            )
        if (hydrating || schema.kind === "loading") return FALLBACKS.loading
        return (
            <FieldsDetectionProvider value={NO_FIELDS}>
                <PlaygroundConfigSection
                    revisionId={revisionId}
                    disabled={disabled}
                    fallbacks={FALLBACKS}
                />
            </FieldsDetectionProvider>
        )
    },
)

AgentBuildPanel.displayName = "AgentBuildPanel"
