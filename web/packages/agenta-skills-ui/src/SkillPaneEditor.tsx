import {useCallback, useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {
    PaneBody,
    useIsPanePhone,
    usePaneFeatures,
    type PaneAction,
    type PaneMenuItem,
} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/styles"
import {useViewHeader, ViewStep} from "@agenta/ui/view-stack"
import {FolderIcon} from "@phosphor-icons/react"

import type {SkillDraft} from "./skillDraft"
import {SkillFields} from "./SkillFields"
import {SkillFilesPanel} from "./SkillFilesPanel"
import {SkillFileView} from "./SkillFileView"
import {SkillProgramsSwitch} from "./SkillProgramsSwitch"
import {useSkillFiles, type OpenSkillFile} from "./useSkillFiles"
import type {SkillUploadStep} from "./useSkillUpload"

/** The `672px` container query below, less the view's 12px at each side. */
const FILES_COLUMN_FROM = 648

export interface SkillPaneEditorProps {
    draft: SkillDraft
    onChange: (next: SkillDraft) => void
    readOnly?: boolean
    /** A save runs: the fields are off, the header stays on. */
    saving?: boolean
    /** A publish runs: everything is off, and the header says what runs. */
    busyReason?: string
    showMissing?: boolean
    /** A skill that is not created yet. */
    isNew?: boolean
    /** Above the hero (banners). */
    notices?: ReactNode
    /** The skill's name; hidden while Files or a file is open. */
    hero: ReactNode
    /** False: this skill has no files to show (a built-in one). */
    hasFiles?: boolean
    /** Header actions before Files. */
    actions?: readonly PaneAction[]
    menu?: readonly PaneMenuItem[]
    /** The upload form takes the place of the fields; Files closes it. */
    upload?: SkillUploadStep | null
}

/** The skill editor of a pane view. Files is a column, or takes the fields' place when narrow. */
export function SkillPaneEditor({
    draft,
    onChange,
    readOnly = false,
    saving = false,
    busyReason,
    showMissing = false,
    isNew = false,
    notices,
    hero,
    hasFiles = true,
    actions = [],
    menu = [],
    upload = null,
}: SkillPaneEditorProps) {
    const t = useT(skillsEditorCatalog)
    const {fileTree, wideLayout} = usePaneFeatures()
    const phone = useIsPanePhone()
    const files = useSkillFiles(draft, onChange)
    const {current, setOpenPath} = files
    const [filesOpen, setFilesOpen] = useState(false)
    const rowRef = useRef<HTMLDivElement>(null)
    const showFiles = hasFiles && fileTree
    const filesShown = showFiles && filesOpen && !upload
    const off = readOnly || saving || Boolean(busyReason)

    const openFile = useCallback<OpenSkillFile>(
        (path, options) => {
            setOpenPath(path, options)
            const width = rowRef.current?.clientWidth ?? 0
            if (!wideLayout || width < FILES_COLUMN_FROM) setFilesOpen(false)
        },
        [setOpenPath, wideLayout],
    )

    const filesAction: PaneAction = {
        key: "files",
        label: t("skills.editor.files"),
        icon: <FolderIcon aria-hidden />,
        display: "icon",
        pressed: filesShown,
        disabledReason: busyReason,
        onSelect: () => {
            upload?.close()
            setFilesOpen(!filesShown)
        },
    }
    // On a phone a menu of one row is that row as a button.
    const single = phone && menu.length === 1 ? menu[0] : undefined
    const singleAction: PaneAction[] = single
        ? [
              {
                  key: single.key,
                  label: single.label,
                  icon: single.icon,
                  display: "icon",
                  onSelect: single.onSelect,
                  disabledReason: busyReason ?? single.disabledReason,
              },
          ]
        : []
    useViewHeader({
        actions: [...actions, ...(showFiles ? [filesAction] : []), ...singleAction],
        menu: single ? [] : menu,
        menuDisabledReason: single || menu.length === 0 ? undefined : busyReason,
    })

    const size = phone ? "content" : "fill"
    const column = wideLayout && "@min-[672px]/pane-view:flex"
    return (
        <PaneBody>
            <span role="status" className="sr-only">
                {busyReason}
            </span>
            {upload ? null : notices}
            <div ref={rowRef} className="flex min-w-0 flex-1 gap-4">
                {filesShown ? (
                    <aside
                        className={cn(
                            "ag-view-enter flex min-w-0 flex-1 flex-col gap-3",
                            wideLayout &&
                                "@min-[672px]/pane-view:w-64 @min-[672px]/pane-view:flex-none",
                        )}
                    >
                        <SkillFilesPanel
                            files={draft.files}
                            allowExecutable={draft.allowExecutable}
                            onAllowExecutable={files.setAllowExecutable}
                            readOnly={off}
                            openPath={current?.path ?? null}
                            onOpen={openFile}
                            onMove={files.move}
                            onRemove={files.remove}
                            onFiles={files.updateFiles}
                        />
                    </aside>
                ) : null}
                <ViewStep
                    step={upload ? "upload" : (current?.path ?? "skill")}
                    index={upload || current ? 1 : 0}
                    className={cn(
                        "min-w-0 flex-1 flex-col gap-4",
                        filesShown ? cn("hidden", column) : "flex",
                    )}
                >
                    {upload ? (
                        upload.body
                    ) : current ? (
                        <SkillFileView
                            file={current}
                            autoFocus={files.focusOpen}
                            onContent={files.setContent}
                            readOnly={off}
                            allowExecutable={draft.allowExecutable}
                            size={size}
                        />
                    ) : (
                        <>
                            {filesShown ? null : hero}
                            <SkillFields
                                draft={draft}
                                onChange={files.set}
                                readOnly={off}
                                showMissing={showMissing}
                                reserveError={isNew && !phone}
                                size={size}
                            />
                            {showFiles && phone && draft.files.length > 0 ? (
                                <SkillProgramsSwitch
                                    checked={draft.allowExecutable}
                                    onChange={files.setAllowExecutable}
                                    disabled={off}
                                />
                            ) : null}
                        </>
                    )}
                </ViewStep>
            </div>
        </PaneBody>
    )
}
