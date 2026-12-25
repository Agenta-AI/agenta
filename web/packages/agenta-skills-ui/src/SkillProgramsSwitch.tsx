import {useId} from "react"

import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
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
    const switchId = useId()
    const hintId = useId()
    return (
        <div className="flex items-center gap-3 rounded-lg bg-muted px-3 py-3">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <label
                    htmlFor={switchId}
                    className="cursor-pointer text-label font-medium text-foreground"
                >
                    {t("skills.editor.allowPrograms")}
                </label>
                <span id={hintId} className="text-meta text-muted-foreground">
                    {t("skills.editor.allowProgramsHint")}
                </span>
            </span>
            <Switch
                id={switchId}
                size="sm"
                aria-describedby={hintId}
                checked={checked}
                disabled={disabled}
                onCheckedChange={onChange}
            />
        </div>
    )
}
