import {useCallback, useMemo, useState} from "react"

import {createAnnotation, updateAnnotation} from "@agenta/entities/annotation"
import {
    annotationStepSlug,
    buildJudgeReview,
    judgeTraceKey,
    sortEvaluatorResults,
    type JudgeVerdict,
} from "@agenta/entities/evaluationRun"
import {
    computeColumnGroup,
    type RunColumnGroup,
    type RunMapping,
    type RunStep,
} from "@agenta/entities/evaluationRun/etl"
import {resolveTraceLinkSpanId} from "@agenta/entities/trace"
import {projectIdAtom, userAtom} from "@agenta/shared/state"
import {useQuery, useQueryClient} from "@tanstack/react-query"
import {atom, useAtomValue, useSetAtom} from "jotai"

import type {ScenarioRow} from "../scenarios/scenarioColumns"

import {scenarioMetricValue, type ScenarioEvaluatorResult} from "./ScenarioFocusResultsTab"
import {fetchJudgeReviews, JUDGE_REVIEWS_QUERY_KEY, type JudgeReview} from "./useRunReviews"

/** One automatic evaluator (a judge) on one test case: what a review of its result names. */
export interface ScenarioJudge {
    /** The key of the group that shows the judge. */
    id: string
    name: string
    slug: string | null
    evaluatorId: string | null
    variantId: string | null
    revisionId: string | null
    traceId: string | null
    /** The result's span, when the run stored one; a save resolves the trace's root span. */
    spanId: string | null
    failed: boolean
    /** A review can link this result: it has a trace and an evaluator. */
    reviewable: boolean
    /** The judge's outputs on this test case, by output field. */
    outputs: Record<string, unknown>
}

/** The flag and number leaves of `outputs`, with their paths (what a reviewer can correct). */
export const scalarLeaves = (
    outputs: Record<string, unknown>,
    prefix: string[] = [],
): {path: string[]; value: unknown}[] =>
    Object.entries(outputs).flatMap(([key, value]) =>
        value && typeof value === "object" && !Array.isArray(value)
            ? scalarLeaves(value as Record<string, unknown>, [...prefix, key])
            : typeof value === "boolean" || typeof value === "number"
              ? [{path: [...prefix, key], value}]
              : [],
    )

/** The output field path a mapping reads (`attributes.ag.data.outputs.a.b` -> `a`, `b`). */
const outputPath = (path: string | null | undefined, name: string): string[] => {
    const at = path?.indexOf("outputs.") ?? -1
    return path && at >= 0 ? path.slice(at + "outputs.".length).split(".") : [name]
}

/** `outputs` with `value` at `path`, nested objects made on the way. */
export const setAtPath = (
    outputs: Record<string, unknown>,
    path: readonly string[],
    value: unknown,
): Record<string, unknown> => {
    const [head, ...rest] = path
    if (rest.length === 0) return {...outputs, [head]: value}
    const inner = outputs[head]
    return {
        ...outputs,
        [head]: setAtPath(
            inner && typeof inner === "object" && !Array.isArray(inner)
                ? (inner as Record<string, unknown>)
                : {},
            rest,
            value,
        ),
    }
}

/**
 * The judges of a test case: the results that are not human, with their step's references, in
 * the Results tab's order (failed first, by name).
 */
export function scenarioJudges(
    row: ScenarioRow,
    groups: readonly RunColumnGroup[],
    judgeResults: readonly ScenarioEvaluatorResult[],
    run: {steps: readonly RunStep[]; mappings: readonly RunMapping[]},
): ScenarioJudge[] {
    const refsOf = new Map(groups.map(({group}) => [group.key, group.refs]))
    // The output path of each mapped column, by group and column name: a review stores the
    // judge's outputs in their own shape, not under the columns' (dotted) names.
    const groupOfStep = new Map(
        run.steps.map((step) => [step.key, computeColumnGroup(step, "").key]),
    )
    const pathOf = new Map(
        run.mappings.flatMap((mapping) => {
            const group = mapping.step?.key ? groupOfStep.get(mapping.step.key) : undefined
            const name = mapping.column?.name
            return group && name ? [[`${group}|${name}`, outputPath(mapping.step?.path, name)]] : []
        }),
    )
    return sortEvaluatorResults(judgeResults).map((result) => {
        const refs = refsOf.get(result.id) ?? null
        const traceId = result.step?.traceId ?? null
        const spanId = result.step?.spanId ?? null
        const evaluatorId = refs?.evaluator?.id ?? null
        return {
            id: result.id,
            name: result.name,
            slug: refs ? annotationStepSlug({references: refs}) : null,
            evaluatorId,
            variantId: refs?.evaluator_variant?.id ?? null,
            revisionId: refs?.evaluator_revision?.id ?? null,
            traceId,
            spanId,
            failed: result.summary.failed,
            reviewable: Boolean(traceId && evaluatorId),
            outputs: (row.cells[result.id] ?? []).reduce<Record<string, unknown>>(
                (outputs, cell) => {
                    const value = scenarioMetricValue(cell.value)
                    if (value === undefined) return outputs
                    const path = pathOf.get(`${result.id}|${cell.name}`) ?? [cell.name]
                    return setAtPath(outputs, path, value)
                },
                {},
            ),
        }
    })
}

/**
 * Reviews saved on this page, by project, judge result and author. The API stores a review a
 * moment after it answers, so a read soon after a save can miss it; until the page reloads, the
 * saved review stands in for the server's copy. The panel then shows it, and the next answer on
 * the judge updates it instead of saving a second review.
 */
export const savedReviewsAtom = atom<Record<string, JudgeReview>>({})
const savedReviewKey = (projectId: string, traceId: string, authorId: string | null) =>
    `${projectId}|${judgeTraceKey(traceId)}|${authorId ?? ""}`

/** The traces of the judge results a review can link. */
const reviewableTraces = (judges: readonly ScenarioJudge[]) =>
    judges.flatMap((judge) => (judge.reviewable && judge.traceId ? [judge.traceId] : []))

/**
 * The saved reviews of the judges of one test case, by judge. A review belongs to its author:
 * `own` holds the current user's review of each judge.
 */
export function useJudgeReviews(judges: readonly ScenarioJudge[]) {
    const projectId = useAtomValue(projectIdAtom) ?? ""
    // The profile `id`, which an annotation stores as its author (not the login uid).
    const userId = useAtomValue(userAtom)?.id ?? null
    const traceIds = useMemo(() => reviewableTraces(judges), [judges])
    const query = useQuery({
        queryKey: [...JUDGE_REVIEWS_QUERY_KEY, "scenario", projectId, ...[...traceIds].sort()],
        enabled: Boolean(projectId) && traceIds.length > 0,
        queryFn: () => fetchJudgeReviews(projectId, traceIds),
    })
    const saved = useAtomValue(savedReviewsAtom)
    const {byJudge, own} = useMemo(() => {
        const judgeOfTrace = new Map(
            judges.flatMap((judge) =>
                judge.traceId ? [[judgeTraceKey(judge.traceId), judge.id]] : [],
            ),
        )
        // A review saved on this page replaces the server's copy by the same author.
        const savedHere = Object.entries(saved).flatMap(([key, review]) =>
            key.startsWith(`${projectId}|`) ? [review] : [],
        )
        const reviews = [
            ...(query.data ?? []).filter(
                (review) => !saved[savedReviewKey(projectId, review.judgeTraceId, review.authorId)],
            ),
            ...savedHere,
        ]
        const all = new Map<string, JudgeReview[]>()
        const mine = new Map<string, JudgeReview>()
        for (const review of reviews) {
            const judgeId = judgeOfTrace.get(judgeTraceKey(review.judgeTraceId))
            if (!judgeId) continue
            all.set(judgeId, [...(all.get(judgeId) ?? []), review])
            if (userId && review.authorId === userId) mine.set(judgeId, review)
        }
        return {byJudge: all, own: mine}
    }, [query.data, saved, judges, userId, projectId])
    // Until the saved reviews are known, a save could not tell an update from a new review.
    return {
        byJudge,
        own,
        ready: traceIds.length === 0 || query.isSuccess,
        isError: query.isError,
        refetch: query.refetch,
    }
}

/** What the user set for one judge in the panel, not saved yet. */
export interface ReviewDraft {
    verdict: JudgeVerdict
    /** On "disagree": the output fields the user changed. */
    corrected: Record<string, unknown>
    note: string
}

const draftOf = (review: JudgeReview | undefined): ReviewDraft | null =>
    review
        ? {
              verdict: review.verdict,
              corrected:
                  review.verdict === "disagree" ? (review.annotation.data.outputs ?? {}) : {},
              note: review.note ?? "",
          }
        : null

const sameDraft = (a: ReviewDraft | null, b: ReviewDraft | null) =>
    JSON.stringify(a) === JSON.stringify(b)

/**
 * The panel's reviews of one test case's judges: the user's answers, corrected values and notes,
 * starting from their saved reviews, and a save that creates or updates one annotation per
 * changed judge. Never writes a judge's step result.
 */
export function useJudgeReviewDrafts({
    judges,
    own,
    testset,
    testcaseId,
}: {
    judges: readonly ScenarioJudge[]
    own: ReadonlyMap<string, JudgeReview>
    testset: {testsetId: string; revisionId: string | null} | null
    testcaseId: string | null
}) {
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const userId = useAtomValue(userAtom)?.id ?? null
    const queryClient = useQueryClient()
    const setSaved = useSetAtom(savedReviewsAtom)
    // Drafts by judge result (its trace), not by judge: the judge is the same on every test case,
    // so a draft made on one test case never shows or saves on the next.
    const [edits, setEdits] = useState<Record<string, ReviewDraft>>({})
    const keyOf = useCallback(
        (judgeId: string) => {
            const judge = judges.find((item) => item.id === judgeId)
            return judge?.traceId ?? null
        },
        [judges],
    )

    const draftFor = useCallback(
        (judgeId: string): ReviewDraft | null => {
            const key = keyOf(judgeId)
            return (key ? edits[key] : undefined) ?? draftOf(own.get(judgeId))
        },
        [edits, own, keyOf],
    )
    const changed = judges.filter(
        (judge) =>
            judge.traceId &&
            edits[judge.traceId] &&
            !sameDraft(edits[judge.traceId], draftOf(own.get(judge.id))),
    )
    const setDraft = useCallback(
        (judgeId: string, next: ReviewDraft) => {
            const key = keyOf(judgeId)
            if (key) setEdits((prev) => ({...prev, [key]: next}))
        },
        [keyOf],
    )

    const saveOne = async (judge: ScenarioJudge) => {
        const draft = judge.traceId ? edits[judge.traceId] : undefined
        if (!draft || !judge.reviewable || !judge.evaluatorId || !judge.traceId) {
            throw new Error(`The result of ${judge.name} cannot be reviewed`)
        }
        // A step result stores no span id: the link names the root span of the judge's trace.
        const spanId = await resolveTraceLinkSpanId({
            projectId,
            traceId: judge.traceId,
            spanId: judge.spanId,
        })
        if (!spanId) throw new Error(`The result of ${judge.name} cannot be reviewed`)
        const payload = buildJudgeReview({
            judge: {
                evaluatorId: judge.evaluatorId,
                slug: judge.slug,
                variantId: judge.variantId,
                revisionId: judge.revisionId,
                name: judge.name,
            },
            testset,
            testcaseId,
            judgeTrace: {traceId: judge.traceId, spanId},
            judgeOutputs: judge.outputs,
            verdict: draft.verdict,
            corrected: draft.corrected,
            note: draft.note,
        })
        const mine = own.get(judge.id)
        const saved = mine
            ? await updateAnnotation(projectId, mine.annotation.trace_id, mine.annotation.span_id, {
                  annotation: {
                      data: payload.data,
                      meta: payload.meta,
                      references: payload.references,
                      links: payload.links,
                  },
              })
            : await createAnnotation(projectId, payload)
        if (!saved) throw new Error(`The review of ${judge.name} was not saved`)
        // A read soon after this one can miss the new review (see `savedReviewsAtom`).
        const review: JudgeReview = {
            judgeTraceId: judge.traceId,
            verdict: draft.verdict,
            note: draft.note.trim() || null,
            authorId: userId,
            at: new Date().toISOString(),
            annotation: saved,
        }
        const key = judge.traceId
        setSaved((prev) => ({...prev, [savedReviewKey(projectId, key, userId)]: review}))
        setEdits((prev) => {
            const {[key]: _saved, ...rest} = prev
            return rest
        })
    }

    /**
     * Saves each changed review; throws when one fails. A saved review leaves the drafts at once,
     * so a retry after a partly failed save does not create it twice.
     */
    const save = async () => {
        try {
            for (const judge of changed) await saveOne(judge)
        } finally {
            // Everyone's reviews are read again; this user's saved ones stay as saved. The run's
            // reviews (Scenarios column, Results marks, agreement tile) show a review once the API
            // has stored it.
            void queryClient.invalidateQueries({
                queryKey: [...JUDGE_REVIEWS_QUERY_KEY, "scenario", projectId],
            })
            void queryClient.invalidateQueries({
                queryKey: [...JUDGE_REVIEWS_QUERY_KEY, "run", projectId],
            })
        }
    }

    /** Drops the drafts of this test case's judges. */
    const discard = useCallback(() => {
        const keys = new Set(judges.flatMap((judge) => (judge.traceId ? [judge.traceId] : [])))
        setEdits((prev) =>
            Object.fromEntries(Object.entries(prev).filter(([key]) => !keys.has(key))),
        )
    }, [judges])

    return {draftFor, setDraft, changedCount: changed.length, save, discard}
}
