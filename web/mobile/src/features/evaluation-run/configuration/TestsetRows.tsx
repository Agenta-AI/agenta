import {useEffect} from "react"

import type {RunTestsetReference} from "@agenta/entities/evaluationRun"
import {revisionMolecule, testsetQueryAtomFamily} from "@agenta/entities/testset"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import runConfigurationCatalog from "@agenta/i18n/catalogs/evaluations.runConfiguration"
import {ReferenceChip} from "@agenta/observability-ui/traceDrawer"
import {Badge, Button, SkeletonBlock} from "@agenta/ui/ui"
import {useQueryClient} from "@tanstack/react-query"
import {useAtomValue, useSetAtom} from "jotai"

import {useRunReferenceLinks} from "../overview/useRunReferenceLinks"

import {ConfigRows, type ConfigRowData} from "./ConfigRows"

const MISSING = "—"

/**
 * The rows of one test set: its name as a chip with the version the run used (a link to the test
 * set when that page is on), how many test cases it has, its columns and description.
 */
export const TestsetRows = ({
    projectId,
    testset,
    differs = false,
}: {
    projectId: string
    testset: RunTestsetReference
    /** Compare mode: the test set differs from the base run's. */
    differs?: boolean
}) => {
    const testsetQuery = useAtomValue(testsetQueryAtomFamily(testset.testsetId))
    const revisionId = testset.revisionId ?? ""
    const revisionQuery = useAtomValue(revisionMolecule.query(revisionId))
    const enableTestcases = useSetAtom(revisionMolecule.atoms.enableWithTestcases)
    const columns = useAtomValue(revisionMolecule.atoms.testcaseColumns(revisionId))
    // The columns come from the test case read, which has its own loading and error state.
    const casesRead = useAtomValue(revisionMolecule.atoms.withTestcasesQueryResult(revisionId))
    const t = useT(runConfigurationCatalog, commonCatalog)
    const queryClient = useQueryClient()
    const links = useRunReferenceLinks()

    // The columns come from the test cases, which a revision loads only when asked.
    useEffect(() => {
        if (revisionId) enableTestcases({revisionId, projectId})
    }, [enableTestcases, revisionId, projectId])

    const caseCount = revisionQuery.data?.data?.testcase_ids?.length
    const description = testsetQuery.data?.description?.trim()
    const columnsPending = Boolean(revisionId) && (revisionQuery.isPending || casesRead.isPending)
    const columnsFailed = Boolean(revisionId) && casesRead.isError

    const rows: ConfigRowData[] = [
        {
            key: "name",
            label: t("evaluations.runConfiguration.testSet"),
            differs,
            value: testsetQuery.data?.name ? (
                <ReferenceChip
                    kind="testset"
                    label={testsetQuery.data.name}
                    href={revisionId ? links.testset(revisionId) : null}
                    identifiers={{
                        id: testset.testsetId,
                        version: testset.version,
                        revisionId: testset.revisionId,
                    }}
                />
            ) : testsetQuery.isPending ? (
                <SkeletonBlock className="h-5 w-32" />
            ) : (
                MISSING
            ),
        },
        {
            key: "cases",
            label: t("evaluations.runConfiguration.testCases"),
            value: caseCount === undefined ? MISSING : caseCount,
        },
        {
            key: "columns",
            label: t("evaluations.runConfiguration.columns"),
            value:
                columns.length > 0 ? (
                    <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
                        {columns.map((column) => (
                            <li key={column}>
                                <Badge variant="default" className="font-mono">
                                    {column}
                                </Badge>
                            </li>
                        ))}
                    </ul>
                ) : columnsFailed ? (
                    <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
                        {t("evaluations.runConfiguration.columnsFailed")}
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                                void queryClient.invalidateQueries({
                                    queryKey: ["revision-with-testcases", projectId, revisionId],
                                })
                            }
                        >
                            {t("common.tryAgain")}
                        </Button>
                    </span>
                ) : columnsPending ? (
                    <SkeletonBlock className="h-5 w-40" />
                ) : (
                    <span className="text-muted-foreground">
                        {t("evaluations.runConfiguration.noColumns")}
                    </span>
                ),
        },
    ]
    if (description) {
        rows.push({key: "description", label: t("common.description"), value: description})
    }
    return <ConfigRows rows={rows} />
}
