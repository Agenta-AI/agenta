import {slugifySkillName} from "@agenta/entity-ui/drill-in"
import {SKILL_DESCRIPTION_MAX, SKILL_NAME_PATTERN, type SkillFile} from "@agenta/skills"

/** What the skill editor edits: the SKILL.md fields in the editor's own names. */
export interface SkillDraft {
    name: string
    description: string
    body: string
    files: SkillFile[]
    allowExecutable: boolean
    disableModelInvocation?: boolean
}

export const EMPTY_SKILL_DRAFT: SkillDraft = {
    name: "",
    description: "",
    body: "",
    files: [],
    allowExecutable: false,
}

const text = (value: unknown): string => (typeof value === "string" ? value : "")

/** A value written by hand may hold anything; a path that is not text is an empty, invalid one. */
const toFile = (entry: unknown): SkillFile => {
    const file: {path?: unknown; content?: unknown} =
        entry && typeof entry === "object" ? entry : {}
    return {...file, path: text(file.path), content: text(file.content)}
}

export const toSkillDraft = (skill?: Record<string, unknown> | null): SkillDraft => ({
    name: text(skill?.name),
    description: text(skill?.description),
    body: text(skill?.body),
    files: Array.isArray(skill?.files) ? skill.files.map(toFile) : [],
    allowExecutable: Boolean(skill?.allow_executable_files),
    ...(skill?.disable_model_invocation != null
        ? {disableModelInvocation: Boolean(skill.disable_model_invocation)}
        : {}),
})

/** The draft as a skill value, with the name as typed. */
export const fromSkillDraft = (draft: SkillDraft): Record<string, unknown> => ({
    name: draft.name,
    description: draft.description,
    body: draft.body,
    files: draft.files,
    allow_executable_files: draft.allowExecutable,
    ...(draft.disableModelInvocation != null
        ? {disable_model_invocation: draft.disableModelInvocation}
        : {}),
})

/** `entry` with the fields the draft changed; every other key of the entry stays as it is. */
export const mergeSkillDraft = (
    entry: Record<string, unknown>,
    draft: SkillDraft,
): Record<string, unknown> => {
    const before = fromSkillDraft(toSkillDraft(entry))
    const next = {...entry}
    for (const [key, value] of Object.entries(fromSkillDraft(draft)))
        if (JSON.stringify(value) !== JSON.stringify(before[key])) next[key] = value
    if (draft.disableModelInvocation == null) delete next.disable_model_invocation
    return next
}

/** The stored name: the typed name when it is a valid slug, else its slug. */
export const draftSkillName = (draft: Pick<SkillDraft, "name">): string =>
    SKILL_NAME_PATTERN.test(draft.name) ? draft.name : slugifySkillName(draft.name)

/** Why the name cannot be saved: nothing typed, or no letter or number to make a slug from. */
export const skillNameProblem = (name: string): "missing" | "invalid" | null =>
    !name.trim() ? "missing" : draftSkillName({name}) ? null : "invalid"

/** The skill name input carries this attribute, so a failed create can move the focus to it. */
export const SKILL_NAME_INPUT = "data-skill-name"

export const toSkillContent = (draft: SkillDraft): Record<string, unknown> => ({
    ...fromSkillDraft(draft),
    name: draftSkillName(draft),
    description: draft.description.trim(),
})

export const descriptionTooLong = (draft: Pick<SkillDraft, "description">): boolean =>
    draft.description.length > SKILL_DESCRIPTION_MAX

/** Nothing typed or added yet: leaving loses nothing. */
export const isSkillDraftEmpty = (draft: SkillDraft): boolean =>
    !draft.name.trim() && !draft.description.trim() && !draft.body.trim() && !draft.files.length

export const sameSkillDraft = (a: SkillDraft, b: SkillDraft): boolean =>
    JSON.stringify(toSkillContent(a)) === JSON.stringify(toSkillContent(b))

/** A folder of a file path ("" at the top), and its base name. */
export const dirOf = (path: string) =>
    path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""
export const baseOf = (path: string) => path.split("/").pop() ?? path
export const isMarkdownPath = (path: string) => /\.(md|markdown|mdx)$/i.test(path)
