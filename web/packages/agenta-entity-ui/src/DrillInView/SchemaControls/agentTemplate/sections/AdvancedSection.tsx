import {IconTile, ListRow, type RowBadge} from "@agenta/ui/composed"
import {SlidersHorizontalIcon} from "@phosphor-icons/react"

import type {AgentTemplateT, ModelHarness, SectionResult} from "./types"

export interface AdvancedSectionParams {
    t: AgentTemplateT
    mh: ModelHarness
    badge: RowBadge | undefined
    /** The sandbox differs from the saved one: the row names it. */
    sandboxChanged: boolean
    /** Opens the list of the parts. */
    openAdvanced: () => void
}

/** Advanced: one row that opens the list of its parts. */
export const advancedSection = ({
    t,
    mh,
    badge,
    sandboxChanged,
    openAdvanced,
}: AdvancedSectionParams): SectionResult => {
    if (!mh.hasAdvanced) return false
    const sandbox = sandboxChanged ? mh.sandboxLabel : undefined
    return {
        key: "advanced",
        icon: <SlidersHorizontalIcon />,
        title: t("entityUi.agentTemplate.advanced"),
        phoneSummary: mh.sandboxLabel
            ? t("entityUi.agentTemplate.sandboxIs", {sandbox: mh.sandboxLabel})
            : undefined,
        onOpen: openAdvanced,
        content: (
            <ListRow
                mark={
                    <IconTile>
                        <SlidersHorizontalIcon />
                    </IconTile>
                }
                title={t("entityUi.agentTemplate.settings")}
                end={
                    sandbox
                        ? {kind: "value", text: sandbox, badge}
                        : badge
                          ? {kind: "badge", badge}
                          : undefined
                }
                onOpen={openAdvanced}
            />
        ),
    }
}
