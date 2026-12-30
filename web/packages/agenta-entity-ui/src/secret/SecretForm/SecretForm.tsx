/** The fields of a named secret, over `useSecretForm`. The host draws the buttons. */
import {CustomSecretFormat} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import secretFormCatalog from "@agenta/i18n/catalogs/entityUi.secretForm"
import {SecretField, Segmented} from "@agenta/ui/composed"
import {Field, Input} from "@agenta/ui/ui"
import {Warning} from "@phosphor-icons/react"

import {SlugField} from "../../shared/SlugField"

import {SecretFieldsTable} from "./SecretFieldsTable"
import type {SecretFormController} from "./useSecretForm"

export interface SecretFormProps {
    controller: SecretFormController
    /** A short note behind a "?" beside the Name label. */
    nameHelp?: string
}

export function SecretForm({controller, nameHelp}: SecretFormProps) {
    const t = useT(secretFormCatalog)
    const {isEditing, format, valueHidden, keyPreview} = controller
    const formats = [
        {label: t("entityUi.secretForm.formatText"), value: CustomSecretFormat.Text},
        {label: "JSON", value: CustomSecretFormat.Json},
    ]
    const keepNote = valueHidden
        ? keyPreview
            ? t("entityUi.secretForm.valueConfiguredPreview", {preview: keyPreview})
            : t("entityUi.secretForm.valueConfigured")
        : undefined

    return (
        <div className="flex flex-col gap-4 ph-no-capture">
            <div>
                <Field label={t("entityUi.secretForm.name")} tooltip={nameHelp}>
                    <Input
                        className="font-mono placeholder:font-sans"
                        autoFocus={!isEditing}
                        autoComplete="off"
                        placeholder={t("entityUi.secretForm.namePlaceholder")}
                        value={controller.name}
                        onChange={(event) => controller.onChangeName(event.target.value)}
                    />
                </Field>
                <SlugField
                    slug={controller.slug}
                    name={controller.name}
                    error={controller.slugError}
                    help={
                        controller.personal
                            ? t("entityUi.secretForm.slugHintPersonal")
                            : t("entityUi.secretForm.slugHint")
                    }
                    onChange={isEditing ? undefined : controller.onChangeSlug}
                />
            </div>

            <div className="flex flex-col gap-2">
                <Segmented
                    block
                    size="sm"
                    aria-label={t("entityUi.secretForm.format")}
                    options={formats}
                    value={format}
                    onChange={(next) => {
                        const picked = formats.find((option) => option.value === next)
                        if (picked) controller.onChangeFormat(picked.value)
                    }}
                />
                <div role="status">
                    {controller.formatCleared ? (
                        <p className="m-0 flex items-start gap-2 text-meta text-muted-foreground">
                            <Warning
                                size={14}
                                aria-hidden
                                className="mt-px shrink-0 text-warning"
                            />
                            {t("entityUi.secretForm.formatCleared")}
                        </p>
                    ) : null}
                </div>
            </div>

            {format === CustomSecretFormat.Text ? (
                <>
                    <Field label={t("entityUi.secretForm.value")} description={keepNote}>
                        <SecretField
                            value={controller.textValue}
                            onChange={controller.setTextValue}
                            placeholder={t("entityUi.secretForm.pasteSecret")}
                        />
                    </Field>
                    <Field
                        label={t("entityUi.secretForm.defaultEnvVar")}
                        optional
                        tooltip={t("entityUi.secretForm.defaultEnvHelp")}
                        error={
                            controller.defaultEnvError
                                ? t("entityUi.secretForm.envInvalid")
                                : undefined
                        }
                    >
                        <Input
                            className="font-mono placeholder:font-sans"
                            placeholder={t("entityUi.secretForm.envPlaceholder")}
                            value={controller.defaultEnvVar}
                            onChange={(event) => controller.setDefaultEnvVar(event.target.value)}
                            autoComplete="off"
                            spellCheck={false}
                        />
                    </Field>
                </>
            ) : (
                <>
                    {keepNote ? (
                        <p className="m-0 text-meta text-muted-foreground">{keepNote}</p>
                    ) : null}
                    <SecretFieldsTable controller={controller} />
                </>
            )}
        </div>
    )
}
