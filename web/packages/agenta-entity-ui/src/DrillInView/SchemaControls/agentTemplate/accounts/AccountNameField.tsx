/**
 * "Account name": the name the author gives one entry of an integration that has several, which
 * the model passes as `run_tool.account`. Used by the integration view (rename) and by the add
 * view's "Add as another account" form.
 */
import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import connectFormCatalog from "@agenta/i18n/catalogs/entityUi.connectForm"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import {Field, Input} from "@agenta/ui/ui"

import {CANVAS_FIELD_LABEL} from "../../../../accounts/ConnectOwnerField"
import type {AccountNameProblem} from "../../toolUtils"

/** The connect form's control: control-md (32, 44 on touch), radius 6, 13 px. */
const CANVAS_CONTROL = "h-control rounded-md text-label"

/** The view's part heading (13/20/600), as "Owner" below it. */
const VIEW_FIELD_LABEL =
    "[&_[data-slot=field-label]]:font-semibold [&_[data-slot=field-label]]:leading-5"

export function AccountNameField({
    value,
    onChange,
    problem,
    appName,
    suggestion,
    help,
    variant,
    disabled,
    autoFocus,
    onEnter,
}: {
    value: string
    onChange: (next: string) => void
    /** Shown under the control; null when the name is fine. */
    problem: AccountNameProblem | null
    /** The app's name, for "Another Gmail account already uses this name." */
    appName: string
    /** The name the placeholder suggests ("e.g. work"). */
    suggestion: string
    /** The muted line under the field. */
    help: ReactNode
    /** `view`: a part of the integration view. `add`: the add view's inline form. */
    variant: "view" | "add"
    disabled?: boolean
    autoFocus?: boolean
    onEnter?: () => void
}) {
    const t = useT(integrationViewsCatalog, connectFormCatalog)
    const error =
        problem === "required"
            ? t("entityUi.connectForm.required")
            : problem === "invalid"
              ? t("entityUi.integrationViews.accountNameInvalid")
              : problem === "taken"
                ? t("entityUi.integrationViews.accountNameTaken", {name: appName})
                : null
    return (
        <div className="flex flex-col gap-1.5">
            <Field
                className={variant === "add" ? CANVAS_FIELD_LABEL : VIEW_FIELD_LABEL}
                label={t("entityUi.integrationViews.accountName")}
                error={error}
            >
                <Input
                    className={CANVAS_CONTROL}
                    value={value}
                    placeholder={t("entityUi.integrationViews.accountNamePlaceholder", {
                        name: suggestion || "work",
                    })}
                    aria-required
                    aria-invalid={problem ? true : undefined}
                    autoFocus={autoFocus}
                    disabled={disabled}
                    // Names are lower case: typing "Work" writes `work`.
                    onChange={(event) => onChange(event.target.value.toLowerCase())}
                    onKeyDown={
                        onEnter
                            ? (event) => {
                                  if (event.key !== "Enter") return
                                  event.preventDefault()
                                  onEnter()
                              }
                            : undefined
                    }
                />
            </Field>
            <span className="text-meta text-muted-foreground">{help}</span>
        </div>
    )
}
