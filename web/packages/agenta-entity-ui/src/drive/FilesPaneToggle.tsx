import {useT} from "@agenta/i18n"
import filesPaneCatalog from "@agenta/i18n/catalogs/entityUi.filesPane"
import {getShortcut, shortcutAria, shortcutFaces} from "@agenta/shared/utils"
import {SimpleTooltip, type SimpleTooltipProps} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {Folder, FolderOpen} from "@phosphor-icons/react"

export function FilesPaneToggle({
    open,
    onToggle,
    disabled = false,
    tooltipSide,
}: {
    open: boolean
    onToggle: () => void
    disabled?: boolean
    tooltipSide?: SimpleTooltipProps["side"]
}) {
    const t = useT(filesPaneCatalog)
    const chord = getShortcut("panel.files")
    return (
        <SimpleTooltip
            title={
                disabled
                    ? t("entityUi.filesPane.openConversationToBrowse")
                    : open
                      ? t("entityUi.filesPane.hideFiles")
                      : t("entityUi.filesPane.showFiles")
            }
            shortcut={chord && !disabled ? shortcutFaces(chord) : undefined}
            side={tooltipSide}
        >
            <span className="inline-flex shrink-0">
                <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={
                        open
                            ? t("entityUi.filesPane.hideFilesPane")
                            : t("entityUi.filesPane.showFilesPane")
                    }
                    aria-pressed={open}
                    aria-keyshortcuts={shortcutAria("panel.files")}
                    disabled={disabled}
                    onClick={onToggle}
                    className="h-control-sm w-7 shrink-0 p-0"
                >
                    {open ? <FolderOpen size={14} weight="fill" /> : <Folder size={14} />}
                </Button>
            </span>
        </SimpleTooltip>
    )
}
