/** The skill view of a skill that only this agent has: Save writes it into the agent's draft. */
import {useRef, useState} from "react"

import type {AgentOnlySkillBodyProps} from "@agenta/editor/drill-in"
import {hasBadFilePath} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {Banner} from "@agenta/ui/composed"
import {UploadSimpleIcon} from "@agenta/ui/icons"
import {useIsPanePhone, usePaneToast, type PaneAction, type PaneMenuItem} from "@agenta/ui/pane"
import {useViewForm, useViewTitle, type ViewForm} from "@agenta/ui/view-stack"
import {CircleNotchIcon} from "@phosphor-icons/react"

import {publishInlineSkill} from "./publishInlineSkill"
import {mergeSkillDraft, toSkillDraft} from "./skillDraft"
import {SkillHero} from "./SkillHero"
import {SkillPaneEditor} from "./SkillPaneEditor"
import {SkippedFilesBanner} from "./SkippedFilesBanner"
import {useSkillMenu} from "./useSkillMenu"
import {useSkillPaste} from "./useSkillPaste"
import {useSkillProblem} from "./useSkillProblem"
import {useSkillUpload} from "./useSkillUpload"

type PublishState =
    | {kind: "idle"}
    | {kind: "publishing"}
    /** The registry does not take this skill as it is; a retry would say the same. */
    | {kind: "refused"; reason: string}

export function AgentOnlySkillBody({
    entry,
    title,
    access,
    onReplace,
    onSave,
    onRemove,
}: AgentOnlySkillBodyProps) {
    const t = useT(skillsEditorCatalog, commonCatalog)
    const toast = usePaneToast()
    const phone = useIsPanePhone()
    // The skill as the view opened it. A builder save meanwhile does not reset the person's edits.
    const [original] = useState(entry)
    const [draft, setDraft] = useState(() => toSkillDraft(original))
    const dirty = JSON.stringify(draft) !== JSON.stringify(toSkillDraft(original))
    useViewTitle(draft.name || title)
    const upload = useSkillUpload({draft, dirty, onApply: setDraft})
    const [saving, setSaving] = useState(false)
    const [publish, setPublish] = useState<PublishState>({kind: "idle"})
    const publishing = publish.kind === "publishing"
    const canEdit = access === "edit"
    const problem = useSkillProblem(draft)
    const value = mergeSkillDraft(original, draft)

    const form: ViewForm = {
        dirty: canEdit && dirty,
        blocked: publishing ? t("skills.editor.publishing") : problem,
        actionRow: canEdit ? undefined : false,
        leaveDescription: t("skills.editor.leaveAgentOnly"),
        saveErrorText: t("skills.editor.saveFailed"),
        save: async () => {
            setSaving(true)
            try {
                return await onSave(value)
            } finally {
                setSaving(false)
            }
        },
    }
    useViewForm(upload.step?.form ?? form)
    useSkillPaste(draft, setDraft, canEdit && !publishing && !saving && !upload.step)

    const runPublish = async () => {
        upload.close()
        setPublish({kind: "publishing"})
        const outcome = await publishInlineSkill(value)
        switch (outcome.kind) {
            case "refused":
                setPublish(outcome)
                return
            case "failed":
                setPublish({kind: "idle"})
                toast.show({
                    kind: "error",
                    text: t("skills.editor.publishFailed"),
                    action: {
                        label: t("common.retry"),
                        onSelect: () => void latestPublish.current(),
                    },
                })
                return
            case "published":
                if (onReplace(outcome.entry)) return
                setPublish({kind: "idle"})
                toast.show({kind: "info", text: t("skills.editor.publishedRowChanged")})
        }
    }

    // Retry publishes the skill as it is then, with the edits made since.
    const latestPublish = useRef(runPublish)
    latestPublish.current = runPublish

    const publishItem: PaneMenuItem = {
        key: "publish",
        label: t("skills.editor.publish"),
        icon: <UploadSimpleIcon aria-hidden />,
        onSelect: () => void runPublish(),
        // The same checks as Save: the registry must not store what the editor blocks.
        disabledReason: problem ?? undefined,
    }
    const menu = useSkillMenu(value, canEdit ? upload.open : undefined, onRemove)
    const actions: PaneAction[] = publishing
        ? [
              {
                  key: "publishing",
                  label: t("skills.editor.publishing"),
                  icon: <CircleNotchIcon aria-hidden />,
                  display: "status",
                  onSelect: () => undefined,
              },
          ]
        : []

    return (
        <SkillPaneEditor
            key={upload.applied}
            upload={upload.step}
            draft={draft}
            onChange={setDraft}
            readOnly={!canEdit}
            saving={saving}
            busyReason={publishing ? t("skills.editor.publishing") : undefined}
            // Save is off while the skill is invalid, so the fields say why at once.
            showMissing={canEdit && problem !== null}
            actions={actions}
            // The builder's own skill shows its text alone.
            hasFiles={access !== "locked"}
            menu={canEdit ? [publishItem, ...menu] : access === "locked" ? [] : menu}
            notices={
                <>
                    {publish.kind === "refused" ? (
                        <Banner tone="destructive">{publish.reason}</Banner>
                    ) : null}
                    {access === "locked" ? (
                        <Banner tone="neutral">{t("skills.editor.builderManages")}</Banner>
                    ) : null}
                    {canEdit && hasBadFilePath(draft.files) ? (
                        <Banner tone="destructive">{t("skills.editor.badPath")}</Banner>
                    ) : null}
                    <SkippedFilesBanner files={upload.skipped} />
                </>
            }
            // A phone shows the skill to read only: its name is in the bar.
            hero={
                phone && !canEdit ? null : (
                    <SkillHero
                        name={draft.name}
                        edit={
                            canEdit
                                ? {
                                      onChange: (name) => setDraft({...draft, name}),
                                      disabled: publishing || saving,
                                      showMissing: true,
                                  }
                                : undefined
                        }
                    />
                )
            }
        />
    )
}
