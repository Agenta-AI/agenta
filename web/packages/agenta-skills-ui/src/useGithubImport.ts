import {useState} from "react"

import {createT, useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {extractApiErrorMessage} from "@agenta/shared/utils"
import {
    importSkillSource,
    scanSkillSource,
    type ScanCandidate,
    type SkillIssue,
} from "@agenta/skills"
import {invalidateSkillsListCache} from "@agenta/skills/state"

import type {SkillCandidate, UnavailableSkill} from "./SkillCandidateList"
import type {LeftOutFile} from "./SkippedFilesBanner"

export interface ImportedSkill {
    workflowSlug?: string
    name?: string
    workflowId?: string
    description?: string
}

interface Found {
    /** The link that was scanned; the import uses it, not the edited field. */
    url: string
    repo: string
    candidates: SkillCandidate[]
    unavailable: UnavailableSkill[]
    /** Files the import leaves out, by candidate. */
    leftOut: Map<string, LeftOutFile[]>
}

export type GithubScan =
    | {kind: "idle"}
    /** The text is not a link to a GitHub repository. */
    | {kind: "invalid"}
    | {kind: "scanning"}
    | {kind: "failed"; reason: string}
    | {kind: "found"; found: Found}

const tNow = createT(skillsEditorCatalog)

const GITHUB_REPO = /^(https?:\/\/)?(www\.)?github\.com\/[\w.-]+\/[\w.-]+/i

/** The server's message, said for a person: a missing repo and a bad link get plain words. */
const errorText = (err: unknown, fallback: string) => {
    const raw = extractApiErrorMessage(err)
    if (/returned 404|not exist|is private/i.test(raw)) return tNow("skills.editor.repoNotFound")
    if (/not a github repository/i.test(raw)) return tNow("skills.editor.notARepo")
    return fallback
}

/** A parser issue in plain words; known codes get a sentence, others lose their code marks. */
const issueText = (issue: SkillIssue | undefined): string | undefined => {
    if (!issue) return undefined
    switch (issue.code) {
        case "description_too_long":
            return tNow("skills.editor.issueDescriptionTooLong")
        case "description_missing":
            return tNow("skills.editor.descriptionMissing")
        case "name_invalid":
            return tNow("skills.editor.nameFormat")
        case "name_too_long":
            return tNow("skills.editor.shorterName")
        case "body_missing":
            return tNow("skills.editor.instructionsMissing")
    }
    return issue.message?.replace(/`/g, "") || undefined
}

const SKIPPED_REASON: Partial<Record<string, LeftOutFile["reason"]>> = {
    file_not_text: "binary",
    file_too_large: "too large",
}

const repoLabel = (url: string) =>
    url
        .trim()
        .replace(/^(https?:\/\/)?(www\.)?github\.com\//, "")
        .replace(/(\.git)?\/?$/, "")

const runsPrograms = ({skill}: ScanCandidate): boolean => {
    if (!skill || typeof skill !== "object") return false
    if ("allow_executable_files" in skill && skill.allow_executable_files) return true
    return (
        "files" in skill &&
        Array.isArray(skill.files) &&
        skill.files.some(
            (file: unknown) =>
                typeof file === "object" &&
                file !== null &&
                "executable" in file &&
                file.executable === true,
        )
    )
}

/** Sorts what the scan found into the skills that can be imported and the ones that cannot. */
const readScan = (url: string, response: Awaited<ReturnType<typeof scanSkillSource>>): Found => {
    const already = new Set(response?.already_imported_paths ?? [])
    const found: Found = {
        url,
        repo: repoLabel(url),
        candidates: [],
        unavailable: [],
        leftOut: new Map(),
    }
    for (const c of response?.scan?.candidates ?? []) {
        const row = {key: c.path_in_repo, title: c.skill?.name || c.path_in_repo}
        if (already.has(c.path_in_repo)) {
            found.unavailable.push({...row, reason: tNow("skills.editor.alreadyAdded")})
            continue
        }
        if (!c.valid) {
            const issue = c.issues?.find((each) => each.code || each.message)
            found.unavailable.push({
                ...row,
                reason: tNow(
                    issue?.code?.startsWith("name_")
                        ? "skills.editor.nameNotValid"
                        : "skills.editor.notValid",
                ),
                detail: issueText(issue),
            })
            continue
        }
        const left = (c.warnings ?? []).flatMap((warning): LeftOutFile[] => {
            const reason = SKIPPED_REASON[warning.code ?? ""]
            return warning.path && reason ? [{path: warning.path, reason}] : []
        })
        if (left.length) found.leftOut.set(c.path_in_repo, left)
        found.candidates.push({
            ...row,
            description: c.skill?.description,
            runsPrograms: runsPrograms(c),
        })
    }
    return found
}

/** Paste a repository link, find its skills, pick some, import them into the registry. */
export function useGithubImport({
    projectId,
    onImported,
}: {
    projectId: string
    onImported: (imported: ImportedSkill[], skipped: number) => void
}) {
    const t = useT(skillsEditorCatalog)
    const [url, setUrlText] = useState("")
    const [scan, setScan] = useState<GithubScan>({kind: "idle"})
    const [picked, setPicked] = useState<Set<string>>(new Set())
    const [importing, setImporting] = useState(false)
    const [importError, setImportError] = useState<string | null>(null)
    const found = scan.kind === "found" ? scan.found : null

    const setUrl = (next: string) => {
        setUrlText(next)
        setScan((current) =>
            current.kind === "invalid" || current.kind === "failed" ? {kind: "idle"} : current,
        )
    }
    const find = async () => {
        const repoUrl = url.trim()
        setImportError(null)
        setPicked(new Set())
        if (!GITHUB_REPO.test(repoUrl)) {
            setScan({kind: "invalid"})
            return
        }
        // A new search drops the last result, so a failed one cannot import the old repo.
        setScan({kind: "scanning"})
        try {
            const response = await scanSkillSource({projectId, repoUrl})
            setScan({kind: "found", found: readScan(repoUrl, response)})
        } catch (err) {
            setScan({kind: "failed", reason: errorText(err, t("skills.editor.readRepoFailed"))})
        }
    }
    /** True when the picked skills are in the registry; the picks stay after a failure. */
    const runImport = async (): Promise<boolean> => {
        if (!found || !picked.size) return false
        setImporting(true)
        setImportError(null)
        try {
            const response = await importSkillSource({
                projectId,
                repoUrl: found.url,
                paths: [...picked],
            })
            invalidateSkillsListCache()
            const imported = (response?.imported ?? []).map((entry) => ({
                workflowSlug: entry.workflow_slug ?? undefined,
                name: entry.name ?? undefined,
                workflowId: entry.workflow_id ?? undefined,
                description: entry.description ?? undefined,
            }))
            if (!imported.length) {
                setImportError(t("skills.editor.noneImported"))
                return false
            }
            onImported(imported, response?.skipped?.length ?? 0)
            return true
        } catch (err) {
            setImportError(errorText(err, t("skills.editor.importFailed")))
            return false
        } finally {
            setImporting(false)
        }
    }

    return {url, setUrl, scan, find, picked, setPicked, importing, importError, runImport}
}

export type GithubImport = ReturnType<typeof useGithubImport>
