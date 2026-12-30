/** The bundled files of a skill: the one path rule, and how a stored value is read. Pure, no React. */
import type {SkillFileEntry} from "./skillUpload"

/** The guide that an empty Skills section and a skill without files link to. */
export const SKILLS_DOCS_HREF = "https://docs.agenta.ai/guides/manage-skills"

const PATH_MAX = 255

export type FilePathProblem =
    | "missing"
    /** Not a relative path with / between plain names. */
    | "slash"
    | "plain"
    | "skillMd"
    | "tooLong"
    | "duplicate"

/** Why a path cannot name a bundled file, or null. Two files of one skill never share a path. */
export function filePathProblem(
    path: string,
    taken: ReadonlySet<string> = new Set(),
): FilePathProblem | null {
    if (!path.trim() || path.endsWith("/")) return "missing"
    if (path.includes("\\") || path.startsWith("/") || /^[A-Za-z]:/.test(path)) return "slash"
    const parts = path.split("/")
    if (parts.some((part) => !part.trim())) return "slash"
    if (parts.some((part) => part === "." || part === "..")) return "plain"
    if (path.toLowerCase() === "skill.md") return "skillMd"
    if (path.length > PATH_MAX) return "tooLong"
    if (taken.has(path)) return "duplicate"
    return null
}

/** The SDK's bundled-path rules: relative, no empty, "." or ".." segment, not SKILL.md. */
export const isSafeSkillPath = (path: string): boolean => {
    const problem = filePathProblem(path)
    return problem === null || problem === "tooLong"
}

/** The bundled files of a skill value; a value written by hand may hold anything. */
export const skillFilesOf = (skill: Record<string, unknown>): SkillFileEntry[] =>
    Array.isArray(skill.files) ? (skill.files as SkillFileEntry[]) : []

/** A file whose path cannot be stored; Save stays off while there is one. */
export const hasBadFilePath = (files: readonly {path: string}[]): boolean => {
    const taken = new Set<string>()
    return files.some(({path}) => {
        const bad = filePathProblem(path, taken) !== null
        taken.add(path)
        return bad
    })
}
