import {memo} from "react"

import {
    AgentConfigSkeleton,
    FieldsDetectionProvider,
    PlaygroundConfigSection,
} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import agentTemplateCatalog from "@agenta/i18n/catalogs/entityUi.agentTemplate"
import {hasPendingHydrationAtomFamily} from "@agenta/playground"
import {EmptyBlock} from "@agenta/ui/composed"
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
        const hydrating = useAtomValue(hasPendingHydrationAtomFamily(revisionId))
        if (hydrating) return FALLBACKS.loading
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
