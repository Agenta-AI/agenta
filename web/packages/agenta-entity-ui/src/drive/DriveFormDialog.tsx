import {useState} from "react"

import {createMount, editMount} from "@agenta/entities/drive"
import {isConflictError, type Mount} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import driveFormCatalog from "@agenta/i18n/catalogs/entityUi.driveForm"
import {projectIdAtom} from "@agenta/shared/state"
import {slugifyBase} from "@agenta/shared/utils"
import {BottomSheet, PHONE_BUTTON_CLASS, useIsPhone} from "@agenta/ui/phone"
import {
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Field,
    Input,
    Textarea,
} from "@agenta/ui/ui"
import {useAtomValue} from "jotai"

export interface DriveFormDialogProps {
    /** The drive to edit; absent creates one. */
    mount?: Mount | null
    /** The drive was saved ("Attach a drive" selects a new drive). */
    onSaved?: (mount: Mount) => void
    /** The dialog has closed: the host drops it. */
    onClosed: () => void
}

/**
 * Create or edit a drive in a dialog, or a bottom sheet on a phone. A new drive is always shared.
 * The slug follows the name until it is edited, and never changes after the create.
 */
export const DriveFormDialog = ({mount, onSaved, onClosed}: DriveFormDialogProps) => {
    const t = useT(commonCatalog, driveFormCatalog)
    const phone = useIsPhone()
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const editing = Boolean(mount)
    const [open, setOpen] = useState(true)
    const [name, setName] = useState(mount?.name ?? "")
    const [description, setDescription] = useState(mount?.description ?? "")
    const [slug, setSlug] = useState(mount?.slug ?? "")
    const [slugTouched, setSlugTouched] = useState(false)
    const [slugOpen, setSlugOpen] = useState(false)
    const [slugError, setSlugError] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)

    const trimmedName = name.trim()
    const valid = Boolean(trimmedName && slug) && !slugError && !saving
    // A taken slug, or a name that gives no slug (no ASCII letters), opens the slug field. A
    // typed slug keeps it open, so the field does not close under the cursor.
    const slugShown =
        !editing && (slugOpen || slugTouched || Boolean(slugError) || Boolean(trimmedName && !slug))
    const close = () => setOpen(false)

    const onChangeName = (next: string) => {
        setName(next)
        setError(null)
        if (!editing && !slugTouched) {
            setSlug(slugifyBase(next))
            setSlugError(null)
        }
    }

    const save = async () => {
        if (!valid) return
        setSaving(true)
        setError(null)
        const fields = {name: trimmedName, description: description.trim() || null}
        try {
            const saved = mount
                ? await editMount({projectId, mountId: mount.id, ...fields})
                : await createMount({projectId, slug, ...fields})
            onSaved?.(saved)
            close()
        } catch (cause) {
            if (!editing && isConflictError(cause)) setSlugError(t("entityUi.driveForm.slugTaken"))
            else setError(t("entityUi.driveForm.saveFailed"))
        } finally {
            setSaving(false)
        }
    }

    const title = editing ? t("entityUi.driveForm.editTitle") : t("entityUi.driveForm.createTitle")
    const saveButton = (
        <Button
            className={phone ? PHONE_BUTTON_CLASS : undefined}
            disabled={!valid}
            onClick={() => void save()}
        >
            {saving
                ? t("common.saving")
                : editing
                  ? t("common.save")
                  : t("entityUi.driveForm.createTitle")}
        </Button>
    )
    const fields = (
        <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
                event.preventDefault()
                void save()
            }}
        >
            <Field
                label={t("entityUi.driveForm.name")}
                tooltip={slug ? t("entityUi.driveForm.nameHelp", {slug}) : undefined}
                labelEnd={
                    // The slug follows the name: it shows here and opens only on Edit.
                    slugShown ? null : (
                        <span className="flex min-w-0 items-center gap-1.5 text-meta text-muted-foreground">
                            {slug ? (
                                <span className="truncate font-mono" title={slug}>
                                    {slug}
                                </span>
                            ) : null}
                            {editing || !slug ? null : (
                                <Button
                                    type="button"
                                    variant="link"
                                    size="sm"
                                    className="h-auto shrink-0 p-0 text-meta"
                                    onClick={() => setSlugOpen(true)}
                                >
                                    {t("common.edit")}
                                </Button>
                            )}
                        </span>
                    )
                }
            >
                <Input
                    autoFocus={!editing}
                    value={name}
                    onChange={(event) => onChangeName(event.target.value)}
                />
            </Field>
            {slugShown ? (
                <Field label={t("entityUi.driveForm.slug")} error={slugError || undefined}>
                    <Input
                        className="font-mono"
                        value={slug}
                        onChange={(event) => {
                            setSlugTouched(true)
                            // A space becomes a hyphen now: slugifyBase trims, so it would drop a
                            // trailing space before the next word is typed.
                            setSlug(slugifyBase(event.target.value.replace(/\s/g, "-")))
                            setSlugError(null)
                        }}
                    />
                </Field>
            ) : null}
            <Field label={t("entityUi.driveForm.description")}>
                <Textarea
                    rows={2}
                    placeholder={t("entityUi.driveForm.descriptionPlaceholder")}
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                />
            </Field>
            {error ? <p className="m-0 text-body text-destructive">{error}</p> : null}
            {/* Enter in the name submits. */}
            <button type="submit" hidden aria-hidden tabIndex={-1} />
        </form>
    )

    if (phone) {
        return (
            <BottomSheet
                open={open}
                onOpenChange={(next) => (next || saving ? undefined : close())}
                title={title}
                showTitle
                actions={saveButton}
                onCloseAutoFocus={onClosed}
            >
                <div className="px-4">{fields}</div>
            </BottomSheet>
        )
    }
    return (
        <Dialog open={open} onOpenChange={(next) => (next || saving ? undefined : close())}>
            <DialogContent onCloseAutoFocus={onClosed}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                </DialogHeader>
                {fields}
                <DialogFooter>
                    <Button variant="outline" disabled={saving} onClick={close}>
                        {t("common.cancel")}
                    </Button>
                    {saveButton}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
