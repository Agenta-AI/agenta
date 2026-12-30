import {useId} from "react"

import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {useIsPanePhone} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/styles"
import {Switch} from "@agenta/ui/ui"

/** The one switch that lets the program files of a skill run: under Files, or in the fields on a phone. */
export function SkillProgramsSwitch({
    checked,
    onChange,
    disabled,
}: {
    checked: boolean
    onChange: (allow: boolean) => void
    disabled: boolean
}) {
    const t = useT(skillsEditorCatalog)
    const phone = useIsPanePhone()
    const switchId = useId()
    const hintId = useId()
    return (
        <div
            className={cn(
                "flex items-start gap-3",
                !phone && "min-h-16 rounded-md bg-muted px-3 py-3",
            )}
        >
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <label
                    htmlFor={switchId}
                    className="cursor-pointer text-label font-medium leading-5 text-foreground"
                >
                    {t("skills.editor.allowPrograms")}
                </label>
                <span id={hintId} className="text-meta font-normal text-muted-foreground">
                    {t("skills.editor.allowProgramsHint")}
                </span>
            </span>
            <Switch
                id={switchId}
                size="sm"
                className="mt-0.5"
                aria-describedby={hintId}
                checked={checked}
                disabled={disabled}
                onCheckedChange={onChange}
            />
        </div>
    )
}
