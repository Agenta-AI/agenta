import {useCallback, useEffect, useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {SimpleTooltip} from "@agenta/ui/composed"
import {useIsExpandedWindow} from "@agenta/ui/hooks"
import {PaneBody, RightPane} from "@agenta/ui/pane"
import {Button} from "@agenta/ui/ui"
import {FolderIcon} from "@phosphor-icons/react"
import {createPortal} from "react-dom"

import type {SkillDraft} from "./skillDraft"
import {SkillFields} from "./SkillFields"
import {SkillFilesPanel} from "./SkillFilesPanel"
import {SkillFileView} from "./SkillFileView"
import {SkillProgramsSwitch} from "./SkillProgramsSwitch"
import {useFillPageHeight} from "./useFillPageHeight"
import {useSkillFiles, type OpenSkillFile} from "./useSkillFiles"

export interface SkillEditorProps {
    draft: SkillDraft
    onChange: (next: SkillDraft) => void
    readOnly?: boolean
    /** Paints empty required fields once a save was tried. */
    showMissing?: boolean
    /** Above the fields (banners). */
    notices?: ReactNode
    /** The page header's place for the Files toggle; null until it mounts. */
    filesToggleSlot: HTMLElement | null
}

/** The skill editor of a page: the fields or one file, and Files in the page's right pane. */
export function SkillEditor({
    draft,
    onChange,
    readOnly = false,
    showMissing = false,
    notices,
    filesToggleSlot,
}: SkillEditorProps) {
    const t = useT(skillsEditorCatalog)
    const files = useSkillFiles(draft, onChange)
    const {current, setOpenPath} = files
    const expanded = useIsExpandedWindow()
    const [filesOpen, setFilesOpen] = useState(expanded)
    // Docked beside the editor on a wide window; a tap away on a narrow one.
    useEffect(() => setFilesOpen(expanded), [expanded])
    const expandedRef = useRef(expanded)
    expandedRef.current = expanded
    const openFile = useCallback<OpenSkillFile>(
        (path, options) => {
            setOpenPath(path, options)
            // Narrow windows show the file in place of the pane.
            if (!expandedRef.current) setFilesOpen(false)
        },
        [setOpenPath],
    )
    const [box, setBox] = useState<HTMLDivElement | null>(null)
    const height = useFillPageHeight(box)
    // The box runs into the page's bottom padding.
    const boxProps = {ref: setBox, style: {height}, className: "-mb-8"}
    // The fields fade in when a file gives them back their place, not on the first paint.
    const [fileShown, setFileShown] = useState(false)
    if (current && !fileShown) setFileShown(true)

    return (
        <div className="flex min-w-0 flex-col gap-4">
            {filesToggleSlot
                ? createPortal(
                      <SimpleTooltip title={t("skills.editor.files")}>
                          <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t("skills.editor.files")}
                              aria-pressed={filesOpen}
                              className={filesOpen ? "bg-selected" : undefined}
                              onClick={() => setFilesOpen((open) => !open)}
                          >
                              <FolderIcon />
                          </Button>
                      </SimpleTooltip>,
                      filesToggleSlot,
                  )
                : null}
            {notices}
            <div
                key={current?.path ?? ""}
                className={fileShown ? "ag-view-enter flex flex-col gap-4" : "flex flex-col gap-4"}
            >
                {current ? (
                    <SkillFileView
                        file={current}
                        autoFocus={files.focusOpen}
                        onContent={files.setContent}
                        readOnly={readOnly}
                        allowExecutable={draft.allowExecutable}
                        size="fill"
                        box={boxProps}
                    />
                ) : (
                    <SkillFields
                        draft={draft}
                        onChange={files.set}
                        readOnly={readOnly}
                        showMissing={showMissing}
                        size="fill"
                        box={boxProps}
                    />
                )}
            </div>
            {/* The docked pane opens with the page; the Name field keeps the focus. */}
            <RightPane
                open={filesOpen}
                onOpenChange={setFilesOpen}
                title={t("skills.editor.files")}
                mark={<FolderIcon aria-hidden />}
                focusOnOpen={false}
            >
                <PaneBody>
                    <SkillFilesPanel
                        files={draft.files}
                        allowExecutable={draft.allowExecutable}
                        readOnly={readOnly}
                        openPath={current?.path ?? null}
                        onOpen={openFile}
                        onMove={files.move}
                        onRemove={files.remove}
                        onFiles={files.updateFiles}
                    />
                    <SkillProgramsSwitch
                        checked={draft.allowExecutable}
                        onChange={files.setAllowExecutable}
                        disabled={readOnly}
                    />
                </PaneBody>
            </RightPane>
        </div>
    )
}
