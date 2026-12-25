import {useState} from "react"

import {applySkillUpload, type SkillUploadMode, type SkippedFile} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {ChoiceSwitch, DropZone, type DropZoneState} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {useViewForm, useViewHeader, useViewStep} from "@agenta/ui/view-stack"

import {fromSkillDraft, toSkillDraft, type SkillDraft} from "./skillDraft"
import {useSkippedFilesText} from "./SkippedFilesBanner"
import {startSkillUpload, useSkillUploadRead} from "./useSkillUploadRead"

const NO_HEADER = {}

/** Upload into an open skill: add the files, or replace it. The result goes to the draft. */
export function SkillUploadStep({
    draft,
    dirty,
    onApply,
    onClose,
}: {
    draft: SkillDraft
    /** The skill under this step has edits. */
    dirty: boolean
    onApply: (next: SkillDraft, skipped: SkippedFile[]) => void
    onClose: () => void
}) {
    const t = useT(skillsEditorCatalog)
    const skippedText = useSkippedFilesText()
    const {read, start} = useSkillUploadRead()
    const [mode, setMode] = useState<SkillUploadMode>("add")
    /** What the upload makes of the skill, or why it cannot be used in this mode. */
    const outcome =
        read.kind === "ready" ? applySkillUpload(fromSkillDraft(draft), read.upload, mode) : null
    const problem =
        !outcome || !("error" in outcome)
            ? null
            : "path" in outcome
              ? t("skills.editor.duplicateUploadPath", {path: outcome.path})
              : outcome.error === "noSkillMd"
                ? t("skills.editor.noSkillMd")
                : t("skills.editor.manySkillMd")

    const count =
        read.kind === "ready"
            ? read.upload.skill.files.length + (read.upload.candidates.length ? 1 : 0)
            : 0
    /** Every file was left out, so there is nothing to upload in either mode. */
    const allSkipped =
        read.kind === "ready" && count === 0 && read.upload.skipped.length
            ? skippedText(read.upload.skipped)
            : null

    useViewHeader(NO_HEADER)
    useViewStep({title: t("skills.editor.upload"), onBack: onClose})
    useViewForm({
        dirty: dirty || read.kind === "ready",
        blocked: allSkipped ?? (count ? problem : t("skills.editor.chooseUpload")),
        saveLabel: t("skills.editor.upload"),
        saveWhenClean: true,
        cancel: onClose,
        save: async () => {
            if (read.kind !== "ready" || !outcome || "error" in outcome) return "stay"
            onApply(toSkillDraft(outcome.skill), read.upload.skipped)
            return "stay"
        },
    })

    let state: DropZoneState
    switch (read.kind) {
        case "idle":
            state = {
                kind: "idle",
                title: t("skills.editor.uploadDrop"),
                text: t("skills.editor.uploadOr"),
            }
            break
        case "reading":
            state = {kind: "busy", title: t("skills.editor.readingUpload"), text: read.name}
            break
        case "failed":
            state = {kind: "error", title: read.reason}
            break
        case "ready":
            state =
                problem && !allSkipped
                    ? {kind: "error", title: t("skills.editor.readUploadFailed"), text: problem}
                    : {
                          kind: "ready",
                          title: read.name,
                          text: allSkipped ?? t("skills.editor.filesRead", {count}),
                      }
    }
    return (
        <PaneBody>
            <DropZone
                state={state}
                overLabel={t("skills.editor.uploadDropOver")}
                browseLabel={t("skills.editor.browseFiles")}
                multiple
                onFiles={(files) => void start(startSkillUpload(files))}
                onTransfer={(transfer) => void start(startSkillUpload(transfer))}
            />
            <ChoiceSwitch
                aria-label={t("skills.editor.uploadMode")}
                value={mode}
                onChange={setMode}
                choices={[
                    {
                        value: "add",
                        label: t("skills.editor.addToSkill"),
                        note: t("skills.editor.addToSkillNote"),
                    },
                    {
                        value: "replace",
                        label: t("skills.editor.replaceSkill"),
                        note: t("skills.editor.replaceSkillNote"),
                    },
                ]}
            />
            <p className="m-0 text-meta text-muted-foreground">{t("skills.editor.textOnly")}</p>
        </PaneBody>
    )
}
