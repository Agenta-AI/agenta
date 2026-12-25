/** What the agent behind a subagent is set up with: model, instructions, apps and skills. */
import {useMemo, type ReactNode} from "react"

import type {SubagentDetail, WorkflowReferenceBridge} from "@agenta/editor/drill-in"
import {harnessCapabilitiesAtomFamily, type HarnessCapabilitiesMap} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import subagentViewsCatalog from "@agenta/i18n/catalogs/entityUi.subagentViews"
import {
    Banner,
    EmptyRow,
    IconTile,
    ListGroup,
    ListRow,
} from "@agenta/ui/composed"
import {getProviderIcon} from "@agenta/ui/select-llm-provider"
import {Compass, Cpu, FileText, Plugs} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {modelLabel} from "../connectionUtils"
import {useIntegrationLogos} from "../hooks/useIntegrationLogos"
import {ProviderLogo} from "../sectionGroups"

import {SubagentDetailSkeleton} from "./SubagentSkeletons"

/** The key the harness catalog query is read under here (the data is global). */
const HARNESS_CATALOG_KEY = "agenta:subagent-detail"

/**
 * The catalog's name for a model id. The detail names no harness, so each harness catalog is
 * asked; null when none knows the id.
 */
const readableModelName = (
    capabilities: HarnessCapabilitiesMap | null,
    modelId: string,
): string | null => {
    for (const harness of Object.keys(capabilities ?? {})) {
        const label = modelLabel(capabilities, harness, modelId)
        if (label && label !== modelId) return label
    }
    return null
}

/** One part: its rows, or one line that says there is nothing. */
const Part = ({
    label,
    icon,
    none,
    children,
}: {
    label: string
    icon: ReactNode
    none: string
    children: ReactNode[]
}) => (
    <ListGroup label={{children: label}}>
        {children.length > 0 ? children : <EmptyRow icon={icon}>{none}</EmptyRow>}
    </ListGroup>
)

export const SubagentDetailParts = ({
    bridge,
    slug,
}: {
    bridge: WorkflowReferenceBridge
    slug: string
}) => {
    const t = useT(subagentViewsCatalog, commonCatalog)
    const {detail, loading, failed, retry} = bridge.useSubagentDetail(slug)
    if (detail) return <LoadedParts detail={detail} />
    if (failed)
        return (
            <Banner tone="warning" actions={[{label: t("common.retry"), onSelect: retry}]}>
                {t("entityUi.subagentViews.configLoadError")}
            </Banner>
        )
    return loading ? <SubagentDetailSkeleton /> : null
}

const LoadedParts = ({detail}: {detail: SubagentDetail}) => {
    const t = useT(subagentViewsCatalog)
    const {model, provider, instructions, integrations, skills} = detail
    // The bridge knows which apps connect; their logos come from the catalog.
    const appKeys = useMemo(() => integrations.map((app) => app.key), [integrations])
    const appByKey = useIntegrationLogos(appKeys)
    const capabilities = useAtomValue(harnessCapabilitiesAtomFamily(HARNESS_CATALOG_KEY))
    const ProviderIcon = provider ? getProviderIcon(provider) : null
    return (
        <>
            <Part
                label={t("entityUi.subagentViews.model")}
                icon={<Cpu />}
                none={t("entityUi.subagentViews.noModel")}
            >
                {model
                    ? [
                          <ListRow
                              key="model"
                              mark={
                                  <IconTile>{ProviderIcon ? <ProviderIcon /> : <Cpu />}</IconTile>
                              }
                              title={readableModelName(capabilities, model) ?? model}
                          />,
                      ]
                    : []}
            </Part>
            <Part
                label={t("entityUi.subagentViews.instructions")}
                icon={<FileText />}
                none={t("entityUi.subagentViews.noInstructions")}
            >
                {instructions
                    ? [
                          <ListRow
                              key="instructions"
                              mark={
                                  <IconTile>
                                      <FileText />
                                  </IconTile>
                              }
                              title={instructions.fileName}
                              preview={instructions.text}
                          />,
                      ]
                    : []}
            </Part>
            <Part
                label={t("entityUi.subagentViews.integrations")}
                icon={<Plugs />}
                none={t("entityUi.subagentViews.noConnectedApps")}
            >
                {integrations.map((app) => {
                    const known = appByKey.get(app.key)
                    return (
                        <ListRow
                            key={app.key}
                            mark={
                                <IconTile>
                                    <ProviderLogo logo={known?.logo} size={14} />
                                </IconTile>
                            }
                            title={known?.name ?? app.key}
                            end={app.permission ? {kind: "value", text: app.permission} : undefined}
                        />
                    )
                })}
            </Part>
            <Part
                label={t("entityUi.subagentViews.skills")}
                icon={<Compass />}
                none={t("entityUi.subagentViews.noSkills")}
            >
                {skills.map((skill) => (
                    <ListRow
                        key={skill}
                        mark={
                            <IconTile>
                                <Compass />
                            </IconTile>
                        }
                        title={skill}
                    />
                ))}
            </Part>
        </>
    )
}
