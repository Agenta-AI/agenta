import {useRef, useState} from "react"

import {
    applySkillUpload,
    readSkillUploadFromDataTransfer,
    readSkillUploadFromFileList,
    type SkillUpload,
    type SkillUploadMode,
    type SkippedFile,
} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {ChoiceSwitch, DropZone, type DropZoneState} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {useViewForm, useViewHeader, useViewStep} from "@agenta/ui/view-stack"

import {fromSkillDraft, toSkillDraft, type SkillDraft} from "./skillDraft"

type UploadRead =
    | {kind: "idle"}
    | {kind: "reading"; name: string}
    | {kind: "ready"; name: string; upload: SkillUpload}
    | {kind: "failed"; reason: string}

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
    const [read, setRead] = useState<UploadRead>({kind: "idle"})
    const [mode, setMode] = useState<SkillUploadMode>("add")
    // Only the last pick counts.
    const run = useRef(0)

    const start = async (name: string, pick: () => Promise<SkillUpload>) => {
        const id = ++run.current
        setRead({kind: "reading", name})
        const next = await pick().then(
            (upload): UploadRead => ({kind: "ready", name, upload}),
            (): UploadRead => ({kind: "failed", reason: t("skills.editor.readUploadFailed")}),
        )
        if (id === run.current) setRead(next)
    }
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

    useViewHeader(NO_HEADER)
    useViewStep({title: t("skills.editor.upload"), onBack: onClose})
    useViewForm({
        dirty: dirty || read.kind === "ready",
        blocked: outcome ? problem : t("skills.editor.chooseUpload"),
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
            state = {kind: "idle"}
            break
        case "reading":
            state = {kind: "busy", text: t("skills.editor.readingUpload")}
            break
        case "failed":
            state = {kind: "error", text: read.reason}
            break
        case "ready": {
            const count = read.upload.skill.files.length + (read.upload.hasSkillMd ? 1 : 0)
            state = problem
                ? {kind: "error", text: problem}
                : {kind: "ready", text: t("skills.editor.filesRead", {count, name: read.name})}
        }
    }
    return (
        <PaneBody>
            <DropZone
                state={state}
                title={t("skills.editor.uploadDrop")}
                hint={read.kind === "idle" ? t("skills.editor.uploadOr") : undefined}
                overLabel={t("skills.editor.uploadDropOver")}
                browseLabel={t("skills.editor.browseFiles")}
                multiple
                onFiles={(files) =>
                    void start(files[0]?.name ?? "", () => readSkillUploadFromFileList(files))
                }
                onTransfer={(transfer) =>
                    void start(transfer.files[0]?.name ?? "", () =>
                        readSkillUploadFromDataTransfer(transfer),
                    )
                }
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
