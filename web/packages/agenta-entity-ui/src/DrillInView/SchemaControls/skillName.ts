/**
 * Client-side mirror of the skill rules pydantic enforces in
 * `sdks/python/agenta/sdk/agents/skills/models.py` and the runner re-checks on the untrusted wire
 * in `services/runner/src/engines/skills.ts`. A name that fails them saves fine (the config is
 * plain JSON to the backend) and then fails the whole agent run on first invoke, so the checks
 * have to exist here too. Keep the constants in sync with the pydantic field bounds.
 */

/** Lowercase alphanumerics joined by single hyphens: the harness uses it as a dir name and `/skill:name`. */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const SKILL_NAME_MAX = 64
export const SKILL_DESCRIPTION_MAX = 1024
export const SKILL_BODY_MAX = 50_000

/** Best-effort slug for a human-written name, offered as a one-click fix. */
export function slugifySkillName(name: string): string {
    return name
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, SKILL_NAME_MAX)
        .replace(/-+$/g, "")
}

export type SkillNameProblem = "missing" | "tooLong" | "format"

/**
 * Why a skill name cannot be stored, or null. Checked as typed: a space at the end or a value that
 * is not text is a format problem, because the SDK refuses it and does not repair it.
 */
export function skillNameProblem(name: unknown): SkillNameProblem | null {
    if (name === undefined || name === null) return "missing"
    if (typeof name !== "string") return "format"
    if (!name.trim()) return "missing"
    if (textLength(name) > SKILL_NAME_MAX) return "tooLong"
    return SKILL_NAME_PATTERN.test(name) ? null : "format"
}

/** The length as the SDK counts it: code points, so an emoji is one. */
export const textLength = (text: string): number => [...text].length

const textInvalid = (value: unknown, max: number): boolean =>
    typeof value !== "string" || !value.trim() || textLength(value) > max

/** The SDK would refuse this inline skill, so a run with it fails. */
export const skillDraftInvalid = (draft: Record<string, unknown>): boolean =>
    skillNameProblem(draft.name) !== null ||
    textInvalid(draft.description, SKILL_DESCRIPTION_MAX) ||
    textInvalid(draft.body, SKILL_BODY_MAX)
