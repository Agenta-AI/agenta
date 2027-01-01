import {memo, useMemo, useRef, useState} from "react"

import {
    filePathProblem,
    readTextFiles,
    SKILLS_DOCS_HREF,
    type FilePathProblem,
} from "@agenta/entity-ui/drill-in"
import {richText, useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import type {SkillFile} from "@agenta/skills"
import {
    Banner,
    DropOverlay,
    EmptyRow,
    FileTree,
    GroupLabel,
    PART,
    type FileTreeEdit,
    type FileTreeFile,
} from "@agenta/ui/composed"
import {COARSE_POINTER_QUERY, useWindowMatch} from "@agenta/ui/hooks"
import {UploadSimpleIcon} from "@agenta/ui/icons"
import {useIsPanePhone} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/styles"
import {DropdownMenuItem} from "@agenta/ui/ui"
import {FileCodeIcon, FileIcon, FilePlusIcon} from "@phosphor-icons/react"

import {baseOf, dirOf} from "./skillDraft"
import {SkillProgramsSwitch} from "./SkillProgramsSwitch"
import {SkippedFilesBanner, type LeftOutFile} from "./SkippedFilesBanner"
import type {OpenSkillFile} from "./useSkillFiles"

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
    onAllowExecutable: (allow: boolean) => void
    readOnly: boolean
    /** The open file; null is SKILL.md. */
    openPath: string | null
    onOpen: OpenSkillFile
    onMove: (from: string, to: string) => void
    /** Removes a file, with Undo. */
    onRemove: (path: string) => void
    /** Applies a change to the latest files, so a stale list never overwrites a newer one. */
    onFiles: (update: (files: SkillFile[]) => SkillFile[]) => void
}

/** The files of a skill. Memoized with stable callbacks, so typing elsewhere skips it. */
export const SkillFilesPanel = memo(function SkillFilesPanel({
    files,
    allowExecutable,
    onAllowExecutable,
    readOnly,
    openPath,
    onOpen,
    onMove,
    onRemove,
    onFiles,
}: SkillFilesPanelProps) {
    const t = useT(skillsEditorCatalog)
    const phone = useIsPanePhone()
    const touch = useWindowMatch(COARSE_POINTER_QUERY)
    const [edit, setEdit] = useState<FileTreeEdit | null>(null)
    const [notice, setNotice] = useState<FilesNotice | null>(null)
    const pickerRef = useRef<HTMLInputElement>(null)
    // "New file" was picked: its field opens once the menu is gone, or the menu takes the focus back.
    const newFile = useRef(false)

    const treeFiles = useMemo<FileTreeFile[]>(
        () => [
            {path: SKILL_MD, pinned: true},
            ...files.map(
                (file): FileTreeFile => ({
                    path: file.path,
                    icon: file.executable ? <FileCodeIcon aria-hidden /> : <FileIcon aria-hidden />,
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
    const moveFile = (from: string, to: string) => {
        setNotice(null)
        onMove(from, to)
    }
    const submit = (path: string, done: FileTreeEdit) => {
        setEdit(null)
        if (done.kind === "rename") {
            if (path !== done.path) moveFile(done.path, path)
            return
        }
        setNotice(null)
        onFiles((current) => [...current, {path, content: ""}])
        onOpen(path, {focus: true})
    }

    const onlyInstructions = readOnly && files.length === 0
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
                          onRemove: (path) => {
                              setNotice(null)
                              onRemove(path)
                          },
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
        <div className="flex min-w-0 flex-col gap-4">
            {notice?.kind === "skipped" ? <SkippedFilesBanner files={notice.files} /> : null}
            {notice?.kind === "clash" ? (
                <Banner tone="warning">
                    {richText(
                        notice.dir
                            ? t("skills.editor.folderHasFile", notice)
                            : t("skills.editor.topLevelHasFile", {name: notice.name}),
                        {code: (name) => <code className="font-mono text-code">{name}</code>},
                    )}
                </Banner>
            ) : null}
            <div className={cn("flex min-w-0 flex-col", PART.labelGap)}>
                <GroupLabel
                    action={
                        readOnly
                            ? undefined
                            : {
                                  kind: "add-menu",
                                  label: t("skills.editor.addFiles"),
                                  onCloseAutoFocus: (event) => {
                                      if (!newFile.current) return
                                      newFile.current = false
                                      event.preventDefault()
                                      setEdit({kind: "new", folder: ""})
                                  },
                                  children: (
                                      <>
                                          <DropdownMenuItem
                                              onSelect={() => {
                                                  newFile.current = true
                                              }}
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
                    {onlyInstructions ? (
                        <EmptyRow icon={<FileIcon aria-hidden />} docsHref={SKILLS_DOCS_HREF}>
                            {t("skills.editor.noFilesReadOnly")}
                        </EmptyRow>
                    ) : (
                        tree
                    )}
                    {files.length === 0 && !readOnly && !edit ? (
                        // As wide as the rows of the tree.
                        <div className="-mx-2 mt-0.5">
                            <EmptyRow icon={<FileIcon aria-hidden />}>
                                {t(
                                    touch || phone
                                        ? "skills.editor.noFilesNoDrop"
                                        : "skills.editor.noFiles",
                                )}
                            </EmptyRow>
                        </div>
                    ) : null}
                    {/* Under the drop cover too, so it hides while files are over the list. */}
                    <div className="mt-4">
                        <SkillProgramsSwitch
                            checked={allowExecutable}
                            onChange={onAllowExecutable}
                            disabled={readOnly}
                        />
                    </div>
                </DropOverlay>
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
