/** The Name and Value fields of an inline "create a secret", for a text secret. */
import {useEffect, type Ref, type RefObject} from "react"

import {useT} from "@agenta/i18n"
import secretFormCatalog from "@agenta/i18n/catalogs/entityUi.secretForm"
import {SecretField} from "@agenta/ui/composed"
import {Field, Input} from "@agenta/ui/ui"

import type {SecretFormController} from "./SecretForm"

const NAME_FIELD_ID = "agent-secret-attach-name"
const VALUE_FIELD_ID = "agent-secret-attach-value"

export function SecretCreateFields({
    controller,
    focusValue = false,
    valueTooltip,
    onNameChange,
    nameRef,
    valueRef,
}: {
    controller: SecretFormController
    /** A seeded name means the value is the only thing left to type. */
    focusValue?: boolean
    /** The help in the Value label's tooltip, or nothing. */
    valueTooltip?: string
    onNameChange: (name: string) => void
    nameRef: Ref<HTMLInputElement>
    valueRef: RefObject<HTMLTextAreaElement | null>
}) {
    const t = useT(secretFormCatalog)
    useEffect(() => {
        if (focusValue) valueRef.current?.focus()
        // On mount only: later the person decides where the focus is.
    }, [])
    return (
        <>
            {/* Without an error the space of its line stays, so Value never moves. */}
            <Field
                label={t("entityUi.secretForm.name")}
                error={controller.slugError ? t("entityUi.secretForm.nameTaken") : undefined}
                className={controller.slugError ? undefined : "pb-5.5"}
            >
                <Input
                    id={NAME_FIELD_ID}
                    ref={nameRef}
                    autoFocus={!focusValue}
                    className="font-mono"
                    placeholder={t("entityUi.secretForm.attachNamePlaceholder")}
                    autoComplete="off"
                    spellCheck={false}
                    value={controller.name}
                    onChange={(event) => {
                        controller.onChangeName(event.target.value)
                        onNameChange(event.target.value)
                    }}
                />
            </Field>
            <Field label={t("entityUi.secretForm.value")} tooltip={valueTooltip}>
                <SecretField
                    id={VALUE_FIELD_ID}
                    fieldRef={valueRef}
                    placeholder={t("entityUi.secretForm.pasteSecret")}
                    value={controller.textValue}
                    onChange={controller.setTextValue}
                />
            </Field>
        </>
    )
}
