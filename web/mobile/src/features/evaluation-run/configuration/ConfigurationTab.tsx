import {runReferencesAtomFamily, type RunHeader} from "@agenta/entities/evaluationRun"
import {useT} from "@agenta/i18n"
import runConfigurationCatalog from "@agenta/i18n/catalogs/evaluations.runConfiguration"
import {useAtomValue} from "jotai"

import {useRunEditDialog} from "../useRunEditDialog"

import {ApplicationConfigSection} from "./ApplicationConfigSection"
import {ConfigSectionNav, type ConfigNavItem} from "./ConfigSectionNav"
import {EvaluatorsConfigSection} from "./EvaluatorsConfigSection"
import {RunSummaryCard} from "./RunSummaryCard"
import {TestsetConfigSection} from "./TestsetConfigSection"
import {useApplicationConfig} from "./useApplicationConfig"
import {useEvaluatorConfigs} from "./useEvaluatorConfigs"

/**
 * The Configuration tab: what the run was set up with. On a wide screen the summary card and the
 * section links sit in a rail that stays in view; on a phone the card comes first, then the
 * sections. "Edit" and "Add evaluator" open the run's edit dialog, as in the old app.
 */
export const ConfigurationTab = ({
    projectId,
    runId,
    header,
}: {
    projectId: string
    runId: string
    header: RunHeader
}) => {
    const t = useT(runConfigurationCatalog)
    const references = useAtomValue(runReferencesAtomFamily(runId))
    const application = useApplicationConfig(runId)
    const evaluators = useEvaluatorConfigs(runId)
    const testsets = references?.testsets ?? []
    const edit = useRunEditDialog(projectId, runId, header)
    const onEdit = edit.canEdit ? edit.open : undefined

    const nav: ConfigNavItem[] = [
        ...(testsets.length > 0
            ? [
                  {
                      id: "config-testset",
                      label: t("evaluations.runConfiguration.testSet"),
                      count: testsets.length,
                  },
              ]
            : []),
        ...(application
            ? [
                  {
                      id: "config-application",
                      label: t("evaluations.runConfiguration.application"),
                      count: 1,
                  },
              ]
            : []),
        {
            id: "config-evaluators",
            label: t("evaluations.runConfiguration.evaluators"),
            count: evaluators.length,
        },
    ]

    return (
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[264px_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-4 lg:self-start">
                <RunSummaryCard runId={runId} header={header} onEdit={onEdit} />
                <ConfigSectionNav items={nav} />
            </div>
            <div className="flex min-w-0 flex-col gap-4">
                <TestsetConfigSection projectId={projectId} testsets={testsets} />
                {application ? <ApplicationConfigSection application={application} /> : null}
                <EvaluatorsConfigSection evaluators={evaluators} onAdd={onEdit} />
            </div>
            {edit.dialog}
        </div>
    )
}
