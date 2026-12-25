import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {Banner} from "@agenta/ui/composed"
import {PaneConfirmDialog} from "@agenta/ui/pane"

/** Archive keeps the skill's address; the registry hides the skill until it is restored. */
export function ArchiveSkillDialog({
    open,
    onOpenChange,
    name,
    usedBy,
    onArchive,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    name: string
    /** How many agents use the skill. */
    usedBy: number
    /** Rejects when the archive fails: the dialog stays open and says so. */
    onArchive: () => Promise<void>
}) {
    const t = useT(skillsEditorCatalog)
    return (
        <PaneConfirmDialog
            open={open}
            onOpenChange={onOpenChange}
            title={t("skills.editor.archiveTitle", {name})}
            description={
                <>
                    <span>{t("skills.editor.archiveBody")}</span>
                    {usedBy ? (
                        <Banner tone="warning">
                            {t("skills.editor.archiveUsed", {count: usedBy})}
                        </Banner>
                    ) : null}
                </>
            }
            confirmLabel={t("skills.editor.archiveSkill")}
            tone="destructive"
            errorText={t("skills.editor.archiveFailed")}
            onConfirm={onArchive}
        />
    )
}
