import {useEffect, useState, type MutableRefObject} from "react"

import {annotationFormController, annotationSessionController} from "@agenta/annotation"
import {
    addRunSteps,
    evaluationRunMolecule,
    evaluationRunQueryKey,
    evaluatorOutputKeys,
    humanAnnotationMappings,
    humanAnnotationStep,
    type EvaluationRun,
    type RunHeader,
} from "@agenta/entities/evaluationRun"
import {
    workflowLatestRevisionQueryAtomFamily,
    workflowQueryAtomFamily,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import annotateCatalog from "@agenta/i18n/catalogs/evaluations.scenarioFocusAnnotate"
import obsAnnotateCatalog from "@agenta/i18n/catalogs/observability.annotate"
import {projectIdAtom} from "@agenta/shared/state"
import {message} from "@agenta/ui/app-message"
import {Alert, Button, LoadingButton} from "@agenta/ui/ui"
import {XIcon} from "@phosphor-icons/react"
import {useQueryClient} from "@tanstack/react-query"
import {useAtomValue, useSetAtom, useStore, type Atom} from "jotai"

import {
    SUBMIT_FAILURE_TEXT,
    useSubmitAnnotations,
} from "@/features/annotations/useSubmitAnnotations"

import type {ScenarioRow} from "../scenarios/scenarioColumns"

import {ScenarioFocusAnnotateClosedRun} from "./ScenarioFocusAnnotateClosedRun"
import {ScenarioFocusAnnotateEvaluators, useRunHumanSteps} from "./ScenarioFocusAnnotateEvaluators"
import {ScenarioFocusAnnotateReviews} from "./ScenarioFocusAnnotateReviews"
import {ScenarioFocusAnnotateTestcase} from "./ScenarioFocusAnnotateTestcase"
import {ScenarioFocusSkeleton} from "./states/ScenarioFocusSkeleton"
import {useJudgeReviewDrafts, type ScenarioJudge} from "./useJudgeReviews"
import {useRunAnnotationSession} from "./useRunAnnotationSession"
import type {JudgeReview} from "./useRunReviews"
import type {TestcaseDraft} from "./useTestcaseDraft"

/** What the drawer's unsaved warning needs from the panel: its drafts, their save and discard. */
export interface AnnotatePanelDrafts {
    /** Annotation values or review drafts not saved yet. */
    dirty: boolean
    /** Saves them; false when the save failed (the panel then shows the error). */
    save: () => Promise<boolean>
    discard: () => void
}

/**
 * The Annotate panel beside the test case drawer: "Annotations" (human evaluators), "Evaluator
 * results" (reviews of the automatic evaluators) and "Test case" (changes to the test case, when
 * the run has a test set revision and the user may edit test sets). The panel's Save stores the
 * annotations and the reviews; the test case part has its own "Save to test set". A page must
 * load this file with `next/dynamic`: it brings the annotation controllers.
 */
export const ScenarioFocusAnnotatePanel = ({
    runId,
    header,
    row,
    judges,
    ownReviews,
    reviewsReady,
    onRetryReviews,
    focusJudge,
    testset,
    draft,
    canEditRun,
    canEditTestsets,
    onClose,
    draftsRef,
}: {
    runId: string
    header: RunHeader
    row: ScenarioRow
    judges: readonly ScenarioJudge[]
    ownReviews: ReadonlyMap<string, JudgeReview>
    /** The saved reviews are loaded: until then the reviews are read only. */
    reviewsReady: boolean
    /** The saved reviews did not load: Try again reads them again. */
    onRetryReviews: (() => void) | null
    focusJudge: string | null
    /** The run's test set with its name and version; null for a run on traces. */
    testset: {
        testsetId: string
        revisionId: string | null
        name: string
        version: number | null
    } | null
    draft: TestcaseDraft
    canEditRun: boolean
    canEditTestsets: boolean
    onClose: () => void
    /** Set to the panel's drafts on each render, for the drawer's unsaved warning. */
    draftsRef: MutableRefObject<AnnotatePanelDrafts | null>
}) => {
    const t = useT(annotateCatalog, obsAnnotateCatalog)
    const scenarioId = row.scenario.id
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const store = useStore()
    const queryClient = useQueryClient()
    const {isOpen, onSaved} = useRunAnnotationSession(runId)
    const run = useRunHumanSteps(runId)
    const submission = useSubmitAnnotations(scenarioId, {runId}, onSaved)
    const formChanges = useAtomValue(
        annotationFormController.selectors.pendingChangeCount(scenarioId),
    )
    const clearSubmitError = useSetAtom(annotationFormController.actions.clearSubmitError)
    const resetEdits = useSetAtom(annotationFormController.actions.resetEdits)
    const formEvaluators = useAtomValue(annotationSessionController.selectors.formEvaluators())
    const setFormEvaluators = useSetAtom(annotationSessionController.actions.setFormEvaluators)
    const reviews = useJudgeReviewDrafts({
        judges,
        own: ownReviews,
        testset,
        testcaseId: row.testcaseId,
    })
    const [saving, setSaving] = useState(false)
    const [failed, setFailed] = useState(false)

    const closed = header.flags.isClosed
    const changes = formChanges + reviews.changedCount

    /**
     * Resolves once `ready` holds for the atom's value in the store. The store follows the query
     * cache a tick after a fetch ends, so a value read right after `refetchQueries` can be old.
     */
    const whenAtom = <Value,>(target: Atom<Value>, ready: (value: Value) => boolean) =>
        new Promise<void>((resolve) => {
            let unsubscribe: (() => void) | null = null
            let done = false
            const check = () => {
                if (done || !ready(store.get(target))) return
                done = true
                unsubscribe?.()
                resolve()
            }
            // The subscription mounts the atom, so a query behind it fetches.
            unsubscribe = store.sub(target, check)
            check()
            if (done) unsubscribe()
        })

    /** Adds the evaluators picked here that the run does not have yet, then reads the run again. */
    const addPickedSteps = async () => {
        const inRun = new Set(run.slugs)
        const picked = (formEvaluators?.added ?? []).filter(
            (ref) => ref.slug && !inRun.has(ref.slug),
        )
        if (picked.length === 0) return
        const {inputKey, invocationKey} = run
        if (!inputKey || !invocationKey) throw new Error("The run has no app step")
        const evaluators = picked.map((ref) => {
            const revision = ref.workflowId
                ? store.get(workflowLatestRevisionQueryAtomFamily(ref.workflowId)).data
                : null
            if (!revision?.id || !ref.slug) throw new Error(`No revision of ${ref.slug}`)
            return {
                revisionId: revision.id,
                workflowId: ref.workflowId,
                variantId: revision.workflow_variant_id ?? null,
                slug: ref.slug,
                outputKeys: evaluatorOutputKeys(revision.data as Record<string, unknown> | null),
            }
        })
        const steps = evaluators.map((evaluator) =>
            humanAnnotationStep(evaluator, inputKey, invocationKey),
        )
        await addRunSteps({
            projectId,
            runId,
            steps,
            mappings: evaluators.flatMap((evaluator) =>
                humanAnnotationMappings(evaluator, invocationKey),
            ),
        })
        await queryClient.refetchQueries({queryKey: evaluationRunQueryKey(runId)})
        // The form reads the run's steps from the store, which has them a tick after the refetch:
        // clearing the picked evaluators before that would hide their typed values from the save.
        const fresh = queryClient.getQueryData<EvaluationRun | null>(evaluationRunQueryKey(runId))
        const kept = new Set((fresh?.data?.steps ?? []).map((step) => step.key))
        const waitFor = steps.flatMap((step) => (kept.has(step.key) ? [step.key] : []))
        await whenAtom(evaluationRunMolecule.selectors.humanAnnotationSteps(runId), (inStore) =>
            waitFor.every((key) => inStore.some((step) => step.key === key)),
        )
        // The new step names its evaluator by revision. Until that revision loads, the form holds
        // the evaluator as pending and hides its typed values from the submit.
        await Promise.all(
            evaluators.map((evaluator) =>
                whenAtom(
                    workflowQueryAtomFamily(evaluator.revisionId),
                    (state) => !(state.isPending && !state.data && state.fetchStatus !== "idle"),
                ),
            ),
        )
        setFormEvaluators({added: [], hidden: formEvaluators?.hidden ?? []})
    }

    const save = async (): Promise<boolean> => {
        if (saving) return false
        setSaving(true)
        setFailed(false)
        try {
            await addPickedSteps()
            const formSaved = formChanges > 0
            if (formSaved) {
                // The form's save reports its own failure and its own success toast.
                await submission.submit()
                if (store.get(annotationFormController.selectors.submitError(scenarioId))) {
                    clearSubmitError(scenarioId)
                    throw new Error("The annotations were not saved")
                }
            }
            if (reviews.changedCount > 0) {
                await reviews.save()
                if (!formSaved)
                    message.success(t("evaluations.scenarioFocusAnnotate.annotationsSaved"))
            }
            return true
        } catch (cause) {
            console.error("Saving the annotations failed", cause)
            setFailed(true)
            return false
        } finally {
            setSaving(false)
        }
    }

    const drafts: AnnotatePanelDrafts = {
        dirty: !closed && changes > 0,
        save,
        discard: () => {
            resetEdits(scenarioId)
            reviews.discard()
            setFailed(false)
        },
    }
    // After every render, so the warning reads this render's drafts; none once the panel closes.
    useEffect(() => {
        draftsRef.current = drafts
        return () => {
            draftsRef.current = null
        }
    })

    const saveTestcase = async () => {
        try {
            await draft.save()
        } catch (cause) {
            console.error("Saving the test case to the test set failed", cause)
            message.error(t("evaluations.scenarioFocusAnnotate.saveToTestsetFailed"))
        }
    }

    return (
        <aside
            aria-label={t("observability.annotate.annotate")}
            className="flex min-h-0 w-full shrink-0 flex-col lg:h-full"
        >
            <div className="flex shrink-0 items-center justify-between gap-2 border-0 border-b border-solid border-border px-4 py-3">
                <h2 className="m-0 text-title">{t("observability.annotate.annotate")}</h2>
                <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("evaluations.scenarioFocusAnnotate.closeAnnotations")}
                    title={t("evaluations.scenarioFocusAnnotate.closeAnnotations")}
                    onClick={onClose}
                >
                    <XIcon />
                </Button>
            </div>
            {closed ? (
                <ScenarioFocusAnnotateClosedRun runId={runId} canReopen={canEditRun} />
            ) : null}
            {failed ? (
                <Alert
                    banner
                    type="error"
                    showIcon
                    message={SUBMIT_FAILURE_TEXT}
                    action={
                        <Button variant="outline" size="sm" onClick={() => void save()}>
                            {t("observability.annotate.tryAgain")}
                        </Button>
                    }
                />
            ) : null}
            {isOpen ? (
                <div inert={saving} className="min-h-0 flex-1 overflow-y-auto">
                    <ScenarioFocusAnnotateEvaluators
                        runId={runId}
                        scenarioId={scenarioId}
                        hasOutput={Boolean(row.invocation?.traceId)}
                        readOnly={closed}
                        canEditRun={canEditRun}
                    />
                    <ScenarioFocusAnnotateReviews
                        judges={judges}
                        draftFor={reviews.draftFor}
                        onDraft={reviews.setDraft}
                        focusJudge={focusJudge}
                        readOnly={closed || !reviewsReady}
                        onRetry={onRetryReviews}
                    />
                    {testset && canEditTestsets ? (
                        <ScenarioFocusAnnotateTestcase
                            draft={draft}
                            testsetName={testset.name}
                            version={testset.version}
                            onSave={() => void saveTestcase()}
                        />
                    ) : null}
                </div>
            ) : (
                <div className="min-h-0 flex-1 p-4">
                    <ScenarioFocusSkeleton />
                </div>
            )}
            {closed ? null : (
                <div className="flex shrink-0 items-center justify-between gap-2 border-0 border-t border-solid border-border px-4 py-3">
                    <span className="text-meta text-muted-foreground">
                        {changes > 0
                            ? t("evaluations.scenarioFocusAnnotate.changeCount", {count: changes})
                            : null}
                    </span>
                    <LoadingButton
                        loading={saving}
                        disabled={changes === 0}
                        onClick={() => void save()}
                    >
                        {t("observability.annotate.save")}
                    </LoadingButton>
                </div>
            )}
        </aside>
    )
}

export default ScenarioFocusAnnotatePanel
