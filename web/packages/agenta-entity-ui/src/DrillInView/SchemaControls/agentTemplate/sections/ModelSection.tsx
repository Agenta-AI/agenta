import {IconTile, ListRow, type RowBadge} from "@agenta/ui/composed"
import {getProviderIcon} from "@agenta/ui/select-llm-provider"
import {CpuIcon} from "@phosphor-icons/react"

import {modelIconProvider} from "../../connectionUtils"

import type {AgentTemplateT, ModelHarness, SectionResult} from "./types"

export interface ModelSectionParams {
    t: AgentTemplateT
    mh: ModelHarness
    config: Record<string, unknown>
    /** On the row: Required, Needs setup, Edited. */
    badge: RowBadge | undefined
    /** Opens the Model view, or the form that sets the model's provider up. */
    openModel: () => void
}

/** The Model section: one row with the model, which opens the Model view. */
export const modelSection = ({
    t,
    mh,
    config,
    badge,
    openModel,
}: ModelSectionParams): SectionResult => {
    if (!mh.hasModelOrHarness) return false
    const provider = modelIconProvider(config.llm)
    const ProviderIcon = provider ? getProviderIcon(provider) : null
    const icon = ProviderIcon ? <ProviderIcon /> : <CpuIcon />
    return {
        key: "model-harness",
        icon,
        title: t("entityUi.agentTemplate.model"),
        phoneSummary: mh.modelSummary,
        onOpen: openModel,
        content: (
            <ListRow
                mark={<IconTile>{icon}</IconTile>}
                title={mh.modelName ?? t("entityUi.agentTemplate.chooseModel")}
                mutedTitle={!mh.modelName}
                tooltip={mh.modelSummary}
                end={badge ? {kind: "badge", badge} : undefined}
                onOpen={openModel}
            />
        ),
    }
}
