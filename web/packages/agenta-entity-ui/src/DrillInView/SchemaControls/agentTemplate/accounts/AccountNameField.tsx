/** "Account name": what the model passes as `run_tool.account` for an app with several accounts. */
import {useT} from "@agenta/i18n"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import {Field, Input} from "@agenta/ui/ui"

import type {AccountNameProblem} from "../../toolUtils"

const PROBLEM = {
    required: "entityUi.integrationViews.accountNameRequired",
    invalid: "entityUi.integrationViews.accountNameInvalid",
    taken: "entityUi.integrationViews.accountNameTaken",
} as const

export function AccountNameField({
    value,
    onChange,
    problem,
    appName,
    suggestion,
    help,
    note,
    disabled,
    autoFocus,
    onEnter,
}: {
    value: string
    onChange: (next: string) => void
    problem: AccountNameProblem | null
    appName: string
    /** The name in the placeholder ("e.g. work"). */
    suggestion: string
    help: string
    /** What the name changes elsewhere, under the field while it has no problem. */
    note?: string
    disabled?: boolean
    autoFocus?: boolean
    onEnter?: () => void
}) {
    const t = useT(integrationViewsCatalog)
    return (
        // The error line has a reserved place, so the fields below do not move.
        <div className="min-h-18 in-data-[part-size=phone]:min-h-21">
            <Field
                label={t("entityUi.integrationViews.accountName")}
                tooltip={help}
                error={problem ? t(PROBLEM[problem], {name: appName}) : null}
            >
                <Input
                    className="font-mono"
                    value={value}
                    placeholder={t("entityUi.integrationViews.accountNamePlaceholder", {
                        name: suggestion || "work",
                    })}
                    aria-required
                    autoFocus={autoFocus}
                    disabled={disabled}
                    // Names are lower case.
                    onChange={(event) => onChange(event.target.value.toLowerCase())}
                    onKeyDown={(event) => {
                        if (event.key !== "Enter" || !onEnter) return
                        event.preventDefault()
                        onEnter()
                    }}
                />
            </Field>
            {note && !problem ? (
                <p className="m-0 pt-1 text-meta text-muted-foreground">{note}</p>
            ) : null}
        </div>
    )
}
