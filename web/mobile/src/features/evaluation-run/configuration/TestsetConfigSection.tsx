import type {RunTestsetReference} from "@agenta/entities/evaluationRun"
import {useT} from "@agenta/i18n"
import runConfigurationCatalog from "@agenta/i18n/catalogs/evaluations.runConfiguration"

import {ConfigSection} from "./ConfigSection"
import {TestsetRows} from "./TestsetRows"

/** The Test set section: one block of rows per test set the run reads. Hidden with none. */
export const TestsetConfigSection = ({
    projectId,
    testsets,
    idSuffix = "",
    differs = false,
}: {
    projectId: string
    testsets: readonly RunTestsetReference[]
    /** Keeps the section id unique when several runs show side by side. */
    idSuffix?: string
    /** Compare mode: the test sets differ from the base run's. */
    differs?: boolean
}) => {
    const t = useT(runConfigurationCatalog)
    if (testsets.length === 0) return null
    return (
        <ConfigSection
            id={`config-testset${idSuffix}`}
            title={t("evaluations.runConfiguration.testSet")}
            subtitle={
                testsets.length > 1
                    ? t("evaluations.runConfiguration.testSetCount", {count: testsets.length})
                    : null
            }
        >
            {testsets.map((testset) => (
                <TestsetRows
                    key={`${testset.testsetId}:${testset.revisionId}`}
                    projectId={projectId}
                    testset={testset}
                    differs={differs}
                />
            ))}
        </ConfigSection>
    )
}
