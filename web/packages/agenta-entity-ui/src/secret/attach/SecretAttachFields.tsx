/** The fields of "Attach a secret", in the attach view and in the dock's dialog. */
import {useRef} from "react"

import {richText, useT} from "@agenta/i18n"
import accountsCatalog from "@agenta/i18n/catalogs/entityUi.accounts"
import needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"
import secretAttachmentCatalog from "@agenta/i18n/catalogs/entityUi.secretAttachment"
import secretViewsCatalog from "@agenta/i18n/catalogs/entityUi.secretViews"
import settingsSecretsCatalog from "@agenta/i18n/catalogs/settings.secrets"
import {Banner, LoadErrorBanner, ScopeChip} from "@agenta/ui/composed"
import {usePaneFeatures} from "@agenta/ui/pane"
import {
    Field,
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from "@agenta/ui/ui"
import {Plus, Robot, Vault} from "@phosphor-icons/react"

import {OwnerScopeField, SCOPE_OF_OWNER} from "../../accounts/OwnerScopeField"
import {needsSetupAskText} from "../../DrillInView/SchemaControls/agentTemplate/needsSetupText"
import {SetupNotice} from "../../DrillInView/SchemaControls/agentTemplate/SetupNotice"
import type {AgentSecretRequestSeed} from "../agentSecretRules"
import {SecretCreateFields} from "../SecretCreateFields"

import {SecretAttachSkeleton} from "./SecretAttachSkeleton"
import {NEW_SECRET} from "./secretChoice"
import type {SecretAttachForm} from "./useSecretAttachForm"

const SECRET_FIELD_ID = "agent-secret-attach-secret"
const ENV_FIELD_ID = "agent-secret-attach-env"
const ITEM_CLASS =
    "[&>span:first-child]:flex [&>span:first-child]:min-w-0 [&>span:first-child]:items-center [&>span:first-child]:gap-2"

export function SecretAttachFields({
    form,
    request,
    onCreateNew,
}: {
    form: SecretAttachForm
    request?: AgentSecretRequestSeed
    /** "Create new secret" goes elsewhere (the right pane's form) instead of opening fields here. */
    onCreateNew?: () => void
}) {
    const t = useT(
        secretAttachmentCatalog,
        secretViewsCatalog,
        accountsCatalog,
        settingsSecretsCatalog,
        needsSetupCatalog,
    )
    const {scopeChip} = usePaneFeatures()
    const nameRef = useRef<HTMLInputElement>(null)
    const valueRef = useRef<HTMLTextAreaElement>(null)
    const creating = form.choice.kind === "new"
    const picked = form.entries.find((entry) => entry.value === form.selected)
    // A seeded name means the value is the only thing left to type.
    const focusValue = Boolean(request?.name.trim()) || form.setup?.reason === "missing"
    const select = (value: string) =>
        value === NEW_SECRET && onCreateNew ? onCreateNew() : form.select(value)
    const createNew = (
        <>
            <Plus size={14} aria-hidden className="shrink-0 text-muted-foreground" />
            <span>{t("entityUi.accounts.createNewSecret")}</span>
        </>
    )
    const vault = <Vault size={14} aria-hidden className="shrink-0 text-muted-foreground" />

    const {listFailure} = form
    if (listFailure?.missing === "all")
        return (
            <LoadErrorBanner
                text={t("settings.secrets.loadFailed")}
                onRetry={listFailure.onRetry}
                retrying={listFailure.retrying}
            />
        )
    if (form.opening) return <SecretAttachSkeleton />

    return (
        <div className="flex flex-col gap-4">
            {form.setup ? (
                <SetupNotice
                    title={t(
                        form.setup.reason === "missing"
                            ? "entityUi.needsSetup.secretMissingTitle"
                            : "entityUi.needsSetup.secretNotSharedTitle",
                        {name: form.setup.name},
                    )}
                    body={
                        form.setup.reason === "missing"
                            ? t("entityUi.needsSetup.secretMissingBody", {
                                  envVar: form.setup.envVar,
                              })
                            : t("entityUi.needsSetup.secretNotSharedBody")
                    }
                    ask={needsSetupAskText(form.setup.requirement)}
                />
            ) : null}
            {request ? (
                <Banner tone="info" icon={<Robot />}>
                    {richText(t("entityUi.secretAttachment.agentAskedFor", {name: request.name}), {
                        name: (text) => <span className="font-mono">{text}</span>,
                    })}
                    {request.reason ? ` ${request.reason}` : ""}
                </Banner>
            ) : null}

            {listFailure ? (
                <LoadErrorBanner
                    tone="warning"
                    text={t("entityUi.secretAttachment.ownNotLoaded")}
                    onRetry={listFailure.onRetry}
                    retrying={listFailure.retrying}
                />
            ) : null}

            <Field label={t("entityUi.secretAttachment.secret")} htmlFor={SECRET_FIELD_ID}>
                <Select value={form.selected} onValueChange={select} disabled={form.loading}>
                    <SelectTrigger id={SECRET_FIELD_ID}>
                        <SelectValue
                            placeholder={
                                form.loading
                                    ? t("entityUi.secretAttachment.loadingSecrets")
                                    : t("entityUi.secretAttachment.selectSecret")
                            }
                        >
                            {creating ? (
                                <span className="flex min-w-0 items-center gap-2">{createNew}</span>
                            ) : picked ? (
                                <span className="flex min-w-0 items-center gap-2">
                                    {vault}
                                    <span className="min-w-0 truncate">{picked.name}</span>
                                    {picked.owner === "user" && scopeChip ? (
                                        // The select's value takes no pointer; the tooltip needs it.
                                        <span className="pointer-events-auto inline-flex">
                                            <ScopeChip
                                                value="me"
                                                tooltip={t("entityUi.secretViews.onlyYouLine")}
                                            />
                                        </span>
                                    ) : null}
                                </span>
                            ) : undefined}
                        </SelectValue>
                    </SelectTrigger>
                    <SelectContent
                        // Radix hands focus back to the trigger on close; send it to the new fields.
                        onCloseAutoFocus={(event) => {
                            if (form.selected !== NEW_SECRET) return
                            event.preventDefault()
                            ;(focusValue ? valueRef.current : nameRef.current)?.focus()
                        }}
                    >
                        {form.entries.map((entry) => (
                            <SelectItem
                                key={entry.value}
                                value={entry.value}
                                className={ITEM_CLASS}
                            >
                                {vault}
                                <span className="min-w-0 truncate">{entry.name}</span>
                                {scopeChip ? (
                                    <ScopeChip value={SCOPE_OF_OWNER[entry.ownerKind]} />
                                ) : null}
                            </SelectItem>
                        ))}
                        {form.canCreate ? (
                            <>
                                {form.entries.length > 0 ? <SelectSeparator /> : null}
                                <SelectItem value={NEW_SECRET} className={ITEM_CLASS}>
                                    {createNew}
                                </SelectItem>
                            </>
                        ) : null}
                    </SelectContent>
                </Select>
            </Field>

            {creating ? (
                <>
                    <SecretCreateFields
                        controller={form.createController}
                        focusValue={focusValue}
                        valueTooltip={
                            form.owner === "user"
                                ? undefined
                                : t("entityUi.secretAttachment.storedInVault")
                        }
                        nameRef={nameRef}
                        valueRef={valueRef}
                        onNameChange={form.onNewSecretName}
                    />
                    {form.owners ? (
                        <OwnerScopeField
                            value={form.owner}
                            owners={form.owners}
                            onChange={form.setOwner}
                        />
                    ) : null}
                </>
            ) : null}

            <Field
                label={t("entityUi.secretAttachment.environmentVariable")}
                tooltip={t("entityUi.secretAttachment.receivesThrough")}
                error={
                    form.envError === "invalid"
                        ? t("entityUi.secretAttachment.envInvalid")
                        : form.envError === "duplicate"
                          ? t("entityUi.secretAttachment.alreadyAttached")
                          : undefined
                }
            >
                <Input
                    id={ENV_FIELD_ID}
                    className="font-mono placeholder:font-sans"
                    value={form.envVar}
                    placeholder={t("entityUi.secretAttachment.envPlaceholder")}
                    onChange={(event) => form.setEnvVar(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                />
            </Field>
        </div>
    )
}
