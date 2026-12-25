import {downloadSkill, skillDownloadKind} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import type {PaneMenuItem} from "@agenta/ui/pane"
import {DownloadSimpleIcon, UploadSimpleIcon} from "@phosphor-icons/react"

/** "Download" (when there is something in it) and "Upload into skill" (when it can be edited). */
export function useSkillMenu(
    skill: Record<string, unknown>,
    onUpload: (() => void) | undefined,
): PaneMenuItem[] {
    const t = useT(skillsEditorCatalog)
    const rows: PaneMenuItem[] = []
    if (skillDownloadKind(skill))
        rows.push({
            key: "download",
            label: t("skills.editor.download"),
            icon: <DownloadSimpleIcon aria-hidden />,
            onSelect: () => void downloadSkill(skill),
        })
    if (onUpload)
        rows.push({
            key: "upload",
            label: t("skills.editor.uploadInto"),
            icon: <UploadSimpleIcon aria-hidden />,
            onSelect: onUpload,
        })
    return rows
}
