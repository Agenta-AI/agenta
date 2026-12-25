import {memo, useEffect, useId, useMemo, useRef, useState} from "react"

import {filePathProblem, readTextFiles, type FilePathProblem} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import type {SkillFile} from "@agenta/skills"
import {
    Banner,
    DropOverlay,
    FileTree,
    GroupLabel,
    type FileTreeEdit,
    type FileTreeFile,
} from "@agenta/ui/composed"
import {COARSE_POINTER_QUERY, useWindowMatch} from "@agenta/ui/hooks"
import {useIsPanePhone, usePaneFeatures, usePaneToast} from "@agenta/ui/pane"
import {DropdownMenuItem, Switch} from "@agenta/ui/ui"
import {FileCodeIcon, FilePlusIcon, UploadSimpleIcon} from "@phosphor-icons/react"

import {baseOf, dirOf, isMarkdownPath} from "./skillDraft"
import {useSkippedFilesText, type LeftOutFile} from "./useSkippedFilesText"

/** The skill's own file: always first, never renamed or removed. */
const SKILL_MD = "SKILL.md"

const PATH_PROBLEM_KEY = {
    missing: "skills.editor.nameFile",
    slash: "skills.editor.useSlash",
    plain: "skills.editor.plainName",
    skillMd: "skills.editor.skillMdReserved",
    tooLong: "skills.editor.shorterName",
    duplicate: "skills.editor.fileExists",
} as const satisfies Record<FilePathProblem, string>

/** What the panel says over the tree. */
type FilesNotice =
    | {kind: "skipped"; files: LeftOutFile[]}
    /** A move that would land on another file. */
    | {kind: "clash"; dir: string; name: string}

/** Reads uploads as text; a path that cannot be stored or is taken is left out, with why. */
async function readUploads(list: File[], taken: ReadonlySet<string>) {
    const {files, skipped} = await readTextFiles(list)
    const paths = new Set(taken)
    const added: SkillFile[] = []
    const left: LeftOutFile[] = [...skipped]
    for (const file of files) {
        const problem = filePathProblem(file.path, paths)
        if (problem) {
            left.push({path: file.path, reason: problem === "duplicate" ? "taken" : "path"})
            continue
        }
        paths.add(file.path)
        added.push(file)
    }
    return {added, left}
}

export interface SkillFilesPanelProps {
    files: SkillFile[]
    allowExecutable: boolean
    readOnly: boolean
    /** The open file; null is SKILL.md. */
    openPath: string | null
    onOpen: (path: string | null) => void
    /** A file moved or went away: `to` is its new path, or null. */
    onMoved: (from: string, to: string | null) => void
    /** Applies a change to the latest files, so a stale list never overwrites a newer one. */
    onFiles: (update: (files: SkillFile[]) => SkillFile[]) => void
    onAllowExecutable: (allow: boolean) => void
}

/** The files of a skill. Memoized with stable callbacks, so typing elsewhere skips it. */
export const SkillFilesPanel = memo(function SkillFilesPanel({
    files,
    allowExecutable,
    readOnly,
    openPath,
    onOpen,
    onMoved,
    onFiles,
    onAllowExecutable,
}: SkillFilesPanelProps) {
    const t = useT(skillsEditorCatalog)
    const skippedText = useSkippedFilesText()
    const toast = usePaneToast()
    const {undoRemove} = usePaneFeatures()
    const phone = useIsPanePhone()
    const touch = useWindowMatch(COARSE_POINTER_QUERY)
    const [edit, setEdit] = useState<FileTreeEdit | null>(null)
    const [notice, setNotice] = useState<FilesNotice | null>(null)
    const pickerRef = useRef<HTMLInputElement>(null)
    const switchId = useId()
    const hintId = useId()

    // Undo writes into this skill's draft, so it goes with the panel.
    const undoToast = useRef<string | null>(null)
    useEffect(
        () => () => {
            if (undoToast.current) toast.dismiss(undoToast.current)
        },
        [toast],
    )

    const treeFiles = useMemo<FileTreeFile[]>(
        () => [
            {path: SKILL_MD, pinned: true},
            ...files.map(
                (file): FileTreeFile => ({
                    path: file.path,
                    icon: isMarkdownPath(file.path) ? undefined : <FileCodeIcon aria-hidden />,
                    meta: file.executable
                        ? {
                              text: t("skills.editor.program"),
                              tooltip: allowExecutable ? undefined : t("skills.editor.programsOff"),
                          }
                        : undefined,
                }),
            ),
        ],
        [allowExecutable, files, t],
    )
    const takenPaths = (except?: string) =>
        new Set(files.map((file) => file.path).filter((path) => path !== except))

    const addFiles = async (list: File[]) => {
        const {added, left} = await readUploads(list, takenPaths())
        if (added.length)
            onFiles((current) => [
                ...current,
                ...added.filter((file) => !current.some((each) => each.path === file.path)),
            ])
        setNotice(left.length ? {kind: "skipped", files: left} : null)
    }
    const removeFile = (path: string) => {
        const index = files.findIndex((file) => file.path === path)
        const removed = files[index]
        if (!removed) return
        setNotice(null)
        onFiles((current) => current.filter((file) => file.path !== path))
        onMoved(path, null)
        if (!undoRemove) return
        undoToast.current = toast.show({
            kind: "success",
            text: t("skills.editor.removed", {name: baseOf(path)}),
            action: {
                label: t("skills.editor.undo"),
                onSelect: () =>
                    onFiles((current) =>
                        current.some((file) => file.path === path)
                            ? current
                            : [...current.slice(0, index), removed, ...current.slice(index)],
                    ),
            },
        })
    }
    const moveFile = (from: string, to: string) => {
        setNotice(null)
        onFiles((current) =>
            current.map((file) => (file.path === from ? {...file, path: to} : file)),
        )
        onMoved(from, to)
    }
    const submit = (path: string, done: FileTreeEdit) => {
        setEdit(null)
        if (done.kind === "rename") {
            if (path !== done.path) moveFile(done.path, path)
            return
        }
        setNotice(null)
        onFiles((current) => [...current, {path, content: ""}])
        onOpen(path)
    }

    const tree = (
        <FileTree
            aria-label={t("skills.editor.files")}
            files={treeFiles}
            selected={openPath ?? SKILL_MD}
            onOpen={(path) => onOpen(path === SKILL_MD ? null : path)}
            editing={
                readOnly
                    ? undefined
                    : {
                          edit,
                          onEdit: setEdit,
                          check: (path, current) => {
                              const problem = filePathProblem(
                                  path,
                                  takenPaths(current.kind === "rename" ? current.path : undefined),
                              )
                              return problem ? t(PATH_PROBLEM_KEY[problem]) : null
                          },
                          onSubmit: submit,
                          onRemove: removeFile,
                          onMove: (path, folder) => {
                              const name = baseOf(path)
                              const to = folder ? `${folder}/${name}` : name
                              if (files.some((file) => file.path === to))
                                  setNotice({kind: "clash", dir: folder, name})
                              else if (dirOf(path) !== folder) moveFile(path, to)
                          },
                          labels: {
                              rename: (name) => t("skills.editor.renameNamed", {name}),
                              remove: (name) => t("skills.editor.removeNamed", {name}),
                              newFileIn: (dir) => t("skills.editor.newFileIn", {dir}),
                              name: t("skills.editor.filePath"),
                              placeholder: t("skills.editor.filePathPlaceholder"),
                          },
                      }
            }
        />
    )

    return (
        <div className="flex min-w-0 flex-col gap-3">
            {notice ? (
                <Banner tone="warning">
                    {notice.kind === "skipped"
                        ? skippedText(notice.files)
                        : notice.dir
                          ? t("skills.editor.folderHasFile", notice)
                          : t("skills.editor.topLevelHasFile", {name: notice.name})}
                </Banner>
            ) : null}
            <div className="flex min-w-0 flex-col gap-1">
                <GroupLabel
                    action={
                        readOnly
                            ? undefined
                            : {
                                  kind: "add-menu",
                                  label: t("skills.editor.addFiles"),
                                  children: (
                                      <>
                                          <DropdownMenuItem
                                              onSelect={() => setEdit({kind: "new", folder: ""})}
                                          >
                                              <FilePlusIcon aria-hidden />
                                              {t("skills.editor.newFile")}
                                          </DropdownMenuItem>
                                          <DropdownMenuItem
                                              onSelect={() => pickerRef.current?.click()}
                                          >
                                              <UploadSimpleIcon aria-hidden />
                                              {t("skills.editor.uploadFiles")}
                                          </DropdownMenuItem>
                                      </>
                                  ),
                              }
                    }
                >
                    {t("skills.editor.files")}
                </GroupLabel>
                <DropOverlay
                    label={t("skills.editor.dropFiles")}
                    onFiles={(list) => void addFiles(list)}
                    disabled={readOnly}
                >
                    {tree}
                    {files.length === 0 && !edit ? (
                        <p className="m-0 px-2 py-3 text-meta text-muted-foreground">
                            {readOnly
                                ? t("skills.editor.noFilesReadOnly")
                                : touch || phone
                                  ? t("skills.editor.noFilesNoDrop")
                                  : t("skills.editor.noFiles")}
                        </p>
                    ) : null}
                </DropOverlay>
            </div>
            <div className="flex items-center gap-3 rounded-lg bg-muted px-3 py-3">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <label
                        htmlFor={switchId}
                        className="cursor-pointer text-label font-medium text-foreground"
                    >
                        {t("skills.editor.allowPrograms")}
                    </label>
                    <span id={hintId} className="text-meta text-muted-foreground">
                        {t("skills.editor.allowProgramsHint")}
                    </span>
                </span>
                <Switch
                    id={switchId}
                    size="sm"
                    aria-describedby={hintId}
                    checked={allowExecutable}
                    disabled={readOnly}
                    onCheckedChange={onAllowExecutable}
                />
            </div>
            <input
                ref={pickerRef}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                    const list = Array.from(event.target.files ?? [])
                    event.target.value = ""
                    if (list.length) void addFiles(list)
                }}
            />
        </div>
    )
})
