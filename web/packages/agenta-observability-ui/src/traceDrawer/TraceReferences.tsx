import {useMemo} from "react"

import {workflowLatestRevisionQueryAtomFamily} from "@agenta/entities/workflow"
import {useT, type CatalogKey} from "@agenta/i18n"
import drawerCatalog from "@agenta/i18n/catalogs/observabilityUi.traceDrawer"
import {useEvaluatorNavigation} from "@agenta/observability/traceDrawer"
import {linksAndReferencesAtom, traceDrawerProjectURLAtom} from "@agenta/observability/traceDrawer"
import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import {getTraceDrawerReferences} from "./referenceSlots"

const titleClass = "text-label"

// The side panel hugs the right edge of the screen, so hovercards open leftward.
const HOVERCARD_PLACEMENT = "bottomRight" as const

const LABEL_KEYS: Record<string, CatalogKey<typeof drawerCatalog>> = {
    evaluator: "observabilityUi.traceDrawer.refEvaluators",
    application: "observabilityUi.traceDrawer.refApplications",
    application_variant: "observabilityUi.traceDrawer.refVariants",
    workflow: "observabilityUi.traceDrawer.refApplications",
    workflow_variant: "observabilityUi.traceDrawer.refVariants",
    environment: "observabilityUi.traceDrawer.refEnvironments",
    testset: "observabilityUi.traceDrawer.refTestSets",
}

interface ReferenceEntry extends Record<string, unknown> {
    key?: string
    id?: string
    slug?: string
}

/**
 * One evaluator chip. Its link opens the evaluator playground, which needs a revision id: the
 * span's own evaluator revision when it names one, else the evaluator's latest revision (resolved
 * the same way as `EvaluatorDetailsPopover`). The chip has no link while the latest resolves.
 */
const EvaluatorReference = ({
    id,
    slug,
    revisionId,
}: {
    id?: string
    slug?: string
    revisionId?: string
}) => {
    const {EvaluatorReferenceLabel} = getTraceDrawerReferences()
    const projectId = useAtomValue(projectIdAtom)
    const {buildEvaluatorTarget} = useEvaluatorNavigation()
    const latestRevisionId =
        useAtomValue(workflowLatestRevisionQueryAtomFamily(revisionId ? "" : (id ?? ""))).data
            ?.id ?? null
    const playgroundRevisionId = revisionId || latestRevisionId

    return (
        <EvaluatorReferenceLabel
            evaluatorId={id}
            evaluatorSlug={slug}
            projectId={projectId}
            href={
                playgroundRevisionId
                    ? (buildEvaluatorTarget({id: playgroundRevisionId, slug})?.href ?? undefined)
                    : undefined
            }
            label={slug}
            openExternally
            hovercardPlacement={HOVERCARD_PLACEMENT}
        />
    )
}

const TraceReferences = () => {
    const t = useT(drawerCatalog)
    const {
        ApplicationReferenceLabel,
        EnvironmentReferenceLabel,
        TestsetTag,
        VariantReferenceLabel,
    } = getTraceDrawerReferences()

    const linksAndReferences = useAtomValue(linksAndReferencesAtom)
    const projectURL = useAtomValue(traceDrawerProjectURLAtom)
    const projectId = useAtomValue(projectIdAtom)

    // The store hands these back as unknown-valued bags; this component reads them as
    // identified references, so name that shape once instead of casting at every read.
    const references = (linksAndReferences?.references ?? []) as ReferenceEntry[]

    const applicationReference = useMemo(
        () =>
            references.find((ref) => ref?.key === "application") ??
            references.find((ref) => ref?.key === "workflow"),
        [references],
    )

    // Find testset_revision reference to get the specific revision ID for testset navigation
    // Evaluations store both testset (with testset ID) and testset_revision (with revision ID)
    const testsetRevisionReference = useMemo(
        () => references.find((ref) => ref?.key === "testset_revision"),
        [references],
    )

    // Find application_revision reference to get the revision ID for variant lookup.
    // Traces store both application_variant (with variant ID) and application_revision (with revision ID).
    // The workflowMolecule resolves by revision ID, so we need the revision reference.
    const applicationRevisionReference = useMemo(
        () =>
            references.find((ref) => ref?.key === "application_revision") ??
            references.find((ref) => ref?.key === "workflow_revision"),
        [references],
    )

    // The span's evaluator revision, used for the evaluator link. It belongs to the evaluator only
    // when the span names one evaluator; with several, each link opens its evaluator's latest.
    const evaluatorRevisionId = useMemo(() => {
        const evaluators = references.filter((ref) => ref?.key === "evaluator")
        if (evaluators.length !== 1) return undefined
        return references.find((ref) => ref?.key === "evaluator_revision")?.id
    }, [references])

    const groupedReferences = useMemo(() => {
        // Only kinds this panel can show, so a trace with none of them gets the empty state.
        const validReferences = references?.filter(
            (reference) =>
                (reference?.id || reference?.slug) && LABEL_KEYS[reference?.key || "other"],
        )

        return validReferences?.reduce<Record<string, ReferenceEntry[]>>((acc, reference) => {
            const key = LABEL_KEYS[reference?.key || "other"]
            if (!acc[key]) acc[key] = []
            acc[key].push(reference)
            return acc
        }, {})
    }, [references])

    const renderReferenceTag = ({key, id, slug}: {key: string; id?: string; slug?: string}) => {
        switch (key) {
            case "application":
            case "workflow":
                return (
                    <ApplicationReferenceLabel
                        applicationId={id ?? null}
                        projectId={projectId}
                        projectURL={projectURL}
                        label={slug}
                        openExternally
                        hovercardPlacement={HOVERCARD_PLACEMENT}
                    />
                )
            case "testset":
                return (
                    <TestsetTag
                        testsetId={id as string}
                        revisionId={testsetRevisionReference?.id}
                        projectId={projectId}
                        projectURL={projectURL}
                        openExternally
                        hovercardPlacement={HOVERCARD_PLACEMENT}
                    />
                )
            case "evaluator":
                return <EvaluatorReference id={id} slug={slug} revisionId={evaluatorRevisionId} />
            case "environment":
                return (
                    <EnvironmentReferenceLabel
                        environmentId={id}
                        environmentSlug={slug}
                        applicationId={applicationReference?.id}
                        projectId={projectId}
                        projectURL={projectURL}
                        label={slug}
                        openExternally
                        hovercardPlacement={HOVERCARD_PLACEMENT}
                    />
                )
            case "application_variant":
            case "workflow_variant": {
                const applicationId = applicationReference?.id || applicationReference?.slug
                // Use the revision ID from application_revision reference for molecule lookup.
                // The variant reference stores a variant ID, but the molecule resolves by revision ID.
                const revisionId = applicationRevisionReference?.id || id
                const href =
                    projectURL && applicationId && revisionId
                        ? `${projectURL}/apps/${encodeURIComponent(
                              applicationId,
                          )}/variants?revisionId=${encodeURIComponent(revisionId)}`
                        : null

                return (
                    <VariantReferenceLabel
                        revisionId={revisionId}
                        projectId={projectId}
                        showVersionPill
                        href={href || undefined}
                        fallbackLabel={slug}
                        openExternally
                        hovercardPlacement={HOVERCARD_PLACEMENT}
                    />
                )
            }
            default:
                return null
        }
    }

    if (!Object.keys(groupedReferences ?? {}).length) {
        return (
            <span className="text-muted-foreground">
                {t("observabilityUi.traceDrawer.noReferences")}
            </span>
        )
    }

    return (
        <div className="flex flex-col gap-3 items-start w-full">
            {Object.entries(groupedReferences || {}).map(([labelKey, refs]) => {
                return (
                    <div key={labelKey} className="flex flex-col gap-1.5 items-start w-full">
                        <span className={titleClass}>
                            {t(labelKey as CatalogKey<typeof drawerCatalog>)}
                        </span>
                        <div className="flex flex-col gap-1">
                            {refs?.map((ref, index) => {
                                const tag = renderReferenceTag({
                                    key: ref.key as string,
                                    id: ref?.id,
                                    slug: ref?.slug,
                                })
                                if (!tag) return null
                                return <span key={`${ref.key}-${ref?.id || index}`}>{tag}</span>
                            })}
                        </div>
                    </div>
                )
            })}
        </div>
    )
}

export default TraceReferences
