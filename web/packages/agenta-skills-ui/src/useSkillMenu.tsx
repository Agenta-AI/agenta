import {downloadSkill, skillDownloadKind} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import skillsAgentCatalog from "@agenta/i18n/catalogs/skills.agent"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {DownloadSimpleIcon, TrashIcon} from "@agenta/ui/icons"
import type {PaneMenuItem} from "@agenta/ui/pane"
import {FileArrowUpIcon} from "@phosphor-icons/react"

/** "Download" (when there is something in it), "Upload into skill" (when it can be edited), "Remove from agent". */
export function useSkillMenu(
    skill: Record<string, unknown>,
    onUpload: (() => void) | undefined,
    onRemove?: () => void,
): PaneMenuItem[] {
    const t = useT(skillsEditorCatalog, skillsAgentCatalog)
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
            icon: <FileArrowUpIcon aria-hidden />,
            onSelect: onUpload,
        })
    if (onRemove)
        rows.push({
            key: "remove",
            label: t("skills.agent.removeFromAgent"),
            icon: <TrashIcon aria-hidden />,
            tone: "destructive",
            onSelect: onRemove,
        })
    return rows
}
