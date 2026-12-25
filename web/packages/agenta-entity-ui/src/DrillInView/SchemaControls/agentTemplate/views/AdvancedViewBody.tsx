import {useT} from "@agenta/i18n"
import advancedViewCatalog from "@agenta/i18n/catalogs/entityUi.advancedView"
import {IconTile, ListGroup, ListRow} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {useViewTitle, type ViewDef, type ViewProps} from "@agenta/ui/view-stack"

import {useAdvancedParts} from "../advancedParts"
import type {AdvancedPartKey} from "../agentConfigScope"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import {agentaToolsView, buildKitView, sandboxView, type AdvancedViewParams} from "./advancedViews"
import {PART_ICON} from "./PartHero"

const PART_VIEW: Record<AdvancedPartKey, ViewDef<AdvancedViewParams>> = {
    sandbox: sandboxView,
    agentaTools: agentaToolsView,
    buildKit: buildKitView,
}

const AdvancedViewBody = ({target, nav}: ViewProps<AdvancedViewParams>) => {
    const t = useT(advancedViewCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const {parts} = useAdvancedParts(writer.schema, writer.agent, writer.revisionId)
    const title = t("entityUi.advancedView.advanced")
    useViewTitle(title)
    return (
        <PaneBody>
            {parts.length ? (
                <ListGroup aria-label={title}>
                    {parts.map(({key, value}) => (
                        <ListRow
                            key={key}
                            mark={<IconTile>{PART_ICON[key]}</IconTile>}
                            title={t(`entityUi.advancedView.${key}`)}
                            end={value ? {kind: "value", text: value} : undefined}
                            onOpen={() => void nav.push?.(PART_VIEW[key], {}, target)}
                        />
                    ))}
                </ListGroup>
            ) : null}
        </PaneBody>
    )
}

export default AdvancedViewBody
