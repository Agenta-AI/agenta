import {useCallback, useMemo, useRef, useState} from "react"

import type {SkillScanCandidate, SkillUploadScan} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {createSkillWorkflow, skillContentSchema} from "@agenta/skills"
import {invalidateSkillsListCache, skillsResolveDataAtom} from "@agenta/skills/state"
import {useAtomValue} from "jotai"

import {refusalOf} from "./refusal"
import type {SkillCandidate} from "./SkillCandidateList"
import {
    descriptionTooLong,
    draftSkillName,
    EMPTY_SKILL_DRAFT,
    isSkillDraftEmpty,
    SKILL_NAME_INPUT,
    toSkillContent,
    toSkillDraft,
    type SkillDraft,
} from "./skillDraft"

export type SkillCreateStep = "choose" | "write" | "upload" | "import"

export interface CreatedSkill {
    workflowSlug: string
    name: string
    workflowId?: string
    description?: string
}

/** The upload picked on the choice step. */
export type SkillUploadRead =
    | {kind: "idle"}
    | {kind: "reading"; name: string}
    | {kind: "failed"; reason: string}

/** How a write ended. "invalid": the form or the registry says what is wrong; a retry cannot help. */
export type SkillWriteResult = "done" | "invalid" | "failed"

/** An upload candidate with its own key: two SKILL.md files can share a folder. */
type KeyedCandidate = SkillScanCandidate & {key: string}

/** After a failed create, the focus goes to the name when the name is the problem. */
const focusName = () =>
    requestAnimationFrame(() =>
        // The shown one: a view under this one in a stack can hold another name input.
        [...document.querySelectorAll<HTMLInputElement>(`[${SKILL_NAME_INPUT}]`)]
            .filter((input) => input.offsetParent !== null)
            .pop()
            ?.focus(),
    )

/** The state of a new skill: the step, the draft, an upload's picks, and the writes. */
export function useSkillCreateFlow({
    projectId,
    onAdded,
    onCreated,
}: {
    projectId: string
    /** Each skill as soon as it is made, also when others of the same upload fail. */
    onAdded?: (skills: CreatedSkill[]) => void
    /** Every picked skill is made. */
    onCreated: (created: CreatedSkill[]) => void
}) {
    const t = useT(skillsEditorCatalog)
    const [step, showStep] = useState<SkillCreateStep>("choose")
    const [draft, setDraft] = useState<SkillDraft>(EMPTY_SKILL_DRAFT)
    const [attempted, setAttempted] = useState(false)
    const [read, setRead] = useState<SkillUploadRead>({kind: "idle"})
    const [busy, setBusy] = useState(false)
    // Set once a create succeeds: the form stays locked until its host navigates away.
    const [done, setDone] = useState(false)
    /** Why the last write did not land. */
    const [error, setError] = useState<string | null>(null)
    const [candidates, setCandidates] = useState<KeyedCandidate[]>([])
    const [picked, setPicked] = useState<Set<string>>(new Set())
    const registry = useAtomValue(skillsResolveDataAtom)
    // Bumped on every step change, so a scan that ends after the user moved on is ignored.
    const run = useRef(0)
    // Upload picks already created by an earlier, partly failed import.
    const createdSoFar = useRef<CreatedSkill[]>([])

    const go = useCallback((next: SkillCreateStep) => {
        run.current += 1
        setRead({kind: "idle"})
        setBusy(false)
        setDone(false)
        setError(null)
        showStep(next)
    }, [])
    const reset = useCallback(() => {
        createdSoFar.current = []
        setDraft(EMPTY_SKILL_DRAFT)
        setAttempted(false)
        setCandidates([])
        setPicked(new Set())
        go("choose")
    }, [go])
    const write = useCallback(
        (next: SkillDraft = EMPTY_SKILL_DRAFT) => {
            setDraft(next)
            setAttempted(false)
            go("write")
        },
        [go],
    )

    const upload = useCallback(
        (pending: Promise<SkillUploadScan>, name: string) => {
            const id = ++run.current
            setRead({kind: "reading", name})
            pending.then(
                (result) => {
                    if (id !== run.current) return
                    const [first] = result.candidates
                    if (!first) {
                        setRead({kind: "failed", reason: t("skills.editor.noSkillMd")})
                        return
                    }
                    if (result.candidates.length === 1) {
                        write(toSkillDraft({...first.skill}))
                        return
                    }
                    createdSoFar.current = []
                    setCandidates(
                        result.candidates.map((c, index) => ({...c, key: `${index}:${c.dir}`})),
                    )
                    // None picked, as on the GitHub step.
                    setPicked(new Set())
                    go("upload")
                },
                () => {
                    if (id === run.current)
                        setRead({kind: "failed", reason: t("skills.editor.readUploadFailed")})
                },
            )
        },
        [go, t, write],
    )

    const createOne = useCallback(
        async (skill: Record<string, unknown>): Promise<CreatedSkill> => {
            const content = skillContentSchema.parse(skill)
            const created = await createSkillWorkflow({projectId, skill: content})
            return {
                workflowSlug: created.slug,
                name: content.name,
                workflowId: created.workflowId,
                description: content.description,
            }
        },
        [projectId],
    )

    const create = useCallback(async (): Promise<SkillWriteResult> => {
        setAttempted(true)
        if (!draftSkillName(draft)) {
            focusName()
            return "invalid"
        }
        if (!draft.description.trim() || descriptionTooLong(draft) || !draft.body.trim())
            return "invalid"
        const content = skillContentSchema.safeParse(toSkillContent(draft))
        if (!content.success) {
            const field = content.error.issues[0]?.path.join(".") || "content"
            setError(t("skills.editor.fieldInvalid", {field}))
            return "invalid"
        }
        setBusy(true)
        setError(null)
        try {
            const created = await createOne(content.data)
            // Stays busy: editing is locked while the host navigates away.
            setDone(true)
            onAdded?.([created])
            onCreated([created])
            invalidateSkillsListCache()
            return "done"
        } catch (err) {
            const reason = refusalOf(err)
            // The host shows any other failure as a toast with Retry.
            setError(reason)
            setBusy(false)
            return reason ? "invalid" : "failed"
        }
    }, [createOne, draft, onAdded, onCreated, t])

    /** Creates every picked skill; the ones that fail stay on the step, still picked. */
    const importUploads = useCallback(async (): Promise<SkillWriteResult> => {
        const chosen = candidates.filter((candidate) => picked.has(candidate.key))
        if (!chosen.length) return "invalid"
        setBusy(true)
        setError(null)
        const failed: KeyedCandidate[] = []
        const added: CreatedSkill[] = []
        for (const candidate of chosen) {
            try {
                added.push(await createOne(toSkillContent(toSkillDraft({...candidate.skill}))))
            } catch {
                failed.push(candidate)
            }
        }
        createdSoFar.current.push(...added)
        if (added.length) {
            invalidateSkillsListCache()
            onAdded?.(added)
        }
        setBusy(false)
        if (failed.length) {
            setError(t("skills.editor.notAdded", {count: failed.length}))
            setCandidates(failed)
            setPicked(new Set(failed.map((candidate) => candidate.key)))
            return "invalid"
        }
        const created = createdSoFar.current
        createdSoFar.current = []
        setDone(true)
        onCreated(created)
        return "done"
    }, [candidates, createOne, onAdded, onCreated, picked, t])

    const uploadCandidates = useMemo<SkillCandidate[]>(
        () =>
            candidates.map((c) => ({
                key: c.key,
                title: c.skill.name || c.dir,
                description: c.skill.description,
                runsPrograms: c.skill.files?.some((file) => file.executable),
            })),
        [candidates],
    )

    const name = draftSkillName(draft)
    // Not after a create: the list then holds the skill just made.
    const duplicate = useMemo(
        () =>
            name && !done
                ? registry.find((item) => (item.skill_name ?? item.name) === name && !item.archived)
                : undefined,
        [done, name, registry],
    )

    return {
        step,
        setStep: go,
        draft,
        setDraft,
        attempted,
        read,
        busy: busy || done,
        error,
        reset,
        write,
        upload,
        create,
        importUploads,
        uploadCandidates,
        picked,
        setPicked,
        duplicate,
        dirty: step === "write" && !isSkillDraftEmpty(draft),
    }
}
