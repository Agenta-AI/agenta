import {useT} from "@agenta/i18n"
import advancedViewCatalog from "@agenta/i18n/catalogs/entityUi.advancedView"
import buildKitCatalog from "@agenta/i18n/catalogs/entityUi.buildKit"
import {Banner, EmptyRow, ListGroup, ListRow} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {InfoIcon} from "@phosphor-icons/react"

import {ToolPermissionBody} from "../ToolPermissionBody"
import {isPickedPreset, toolChoiceOptions, toolPresetOptions} from "../toolPresets"
import {useAgentConfigWriter} from "../useAgentConfigWriter"
import {
    buildKitChoice,
    buildKitOverrides,
    buildKitPreset,
    useBuildKit,
    withBuildKitPreset,
    withBuildKitTool,
    type BuildKitTool,
} from "../useBuildKit"

import type {AdvancedViewParams} from "./advancedViews"
import {PART_ICON, PartHero} from "./PartHero"

const BuildKitViewBody = ({target}: ViewProps<AdvancedViewParams>) => {
    const t = useT(advancedViewCatalog, buildKitCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const {present, ready, state, onChange, tools, embeds} = useBuildKit(writer.revisionId)
    useViewTitle(t("entityUi.advancedView.buildKit"))
    const byKey = new Map<string, BuildKitTool>(tools.map((tool) => [tool.key, tool]))
    const off = !ready || writer.readOnly
    return (
        <PaneBody>
            <PartHero part="buildKit" />
            {!present ? null : tools.length === 0 ? (
                <EmptyRow icon={PART_ICON.buildKit}>
                    {t("entityUi.buildKit.noBuildKitTools")}
                </EmptyRow>
            ) : (
                <ToolPermissionBody
                    catalog={{
                        kind: "ready",
                        tools,
                        empty: {title: t("entityUi.buildKit.noBuildKitTools")},
                    }}
                    ownTools
                    searchable={false}
                    disabled={off}
                    toolsDisabled={!state.enabled}
                    valueOf={(row) => {
                        const tool = byKey.get(row.key)
                        return tool ? buildKitChoice(state, tool) : "deny"
                    }}
                    optionsOf={() => toolChoiceOptions()}
                    onChangeTool={(op, permission) => {
                        if (permission === "inherit" || permission === "allow_reads") return
                        onChange(withBuildKitTool(state, op, permission))
                    }}
                    presets={{
                        options: toolPresetOptions({fixed: false}),
                        value: buildKitPreset(state, tools),
                        overrideCount: buildKitOverrides(state, tools),
                        onPick: (preset) => {
                            if (isPickedPreset(preset)) onChange(withBuildKitPreset(state, preset))
                        },
                    }}
                />
            )}
            {embeds.length ? (
                <ListGroup label={{children: t("entityUi.buildKit.includedWhileActive")}}>
                    {embeds.map((embed) => (
                        <ListRow key={embed.key} title={embed.name} tooltip={embed.description} />
                    ))}
                </ListGroup>
            ) : null}
            {present && !state.enabled ? (
                <Banner tone="neutral" icon={<InfoIcon />}>
                    {t("entityUi.buildKit.buildKitOff")}
                </Banner>
            ) : null}
        </PaneBody>
    )
}

export default BuildKitViewBody
