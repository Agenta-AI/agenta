import {useRef, useState} from "react"

import {createMount, editMount} from "@agenta/entities/drive"
import {isConflictError, type Mount} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import driveFormCatalog from "@agenta/i18n/catalogs/entityUi.driveForm"
import {projectIdAtom} from "@agenta/shared/state"
import {slugifyBase} from "@agenta/shared/utils"
import {usePaneToast} from "@agenta/ui/pane"
import {Field, Input, Textarea} from "@agenta/ui/ui"
import {useAtomValue} from "jotai"

import {FormDialog} from "../shared/FormDialog"
import {SlugField} from "../shared/SlugField"

const TOAST_ID = "drive-form"

export interface DriveFormDialogProps {
    /** The drive to edit; absent creates one. */
    mount?: Mount | null
    /** The drive was saved ("Attach a volume" selects a new drive). */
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
    const toast = usePaneToast(mount?.id ?? TOAST_ID)
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const editing = Boolean(mount)
    const [open, setOpen] = useState(true)
    const [name, setName] = useState(mount?.name ?? "")
    const [description, setDescription] = useState(mount?.description ?? "")
    const [slug, setSlug] = useState(mount?.slug ?? "")
    const [slugTouched, setSlugTouched] = useState(false)
    const [slugError, setSlugError] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)

    const trimmedName = name.trim()
    const trimmedDescription = description.trim() || null
    const changed =
        !mount || trimmedName !== mount.name || trimmedDescription !== (mount.description || null)
    const canSave = Boolean(trimmedName && slug) && changed && !slugError && !saving

    const onChangeName = (next: string) => {
        setName(next)
        if (!editing && !slugTouched) {
            setSlug(slugifyBase(next))
            setSlugError(null)
        }
    }

    const save = async () => {
        if (!canSave) return
        toast.dismiss(TOAST_ID)
        setSaving(true)
        const fields = {name: trimmedName, description: trimmedDescription}
        try {
            const saved = mount
                ? await editMount({projectId, mountId: mount.id, ...fields})
                : await createMount({projectId, slug, ...fields})
            onSaved?.(saved)
            setOpen(false)
        } catch (cause) {
            if (!editing && isConflictError(cause)) setSlugError(t("entityUi.driveForm.slugTaken"))
            else
                toast.show({
                    id: TOAST_ID,
                    kind: "error",
                    text: t("entityUi.driveForm.saveFailed"),
                    pinned: true,
                    action: {label: t("common.retry"), onSelect: () => void saveRef.current()},
                })
        } finally {
            setSaving(false)
        }
    }
    // Retry saves the form as it is now.
    const saveRef = useRef(save)
    saveRef.current = save

    return (
        <FormDialog
            open={open}
            title={
                editing ? t("entityUi.driveForm.editTitle") : t("entityUi.driveForm.createTitle")
            }
            saveLabel={editing ? t("common.save") : t("entityUi.driveForm.createTitle")}
            saving={saving}
            canSave={canSave}
            onSave={() => void save()}
            onClose={() => setOpen(false)}
            onClosed={onClosed}
        >
            <form
                className="flex flex-col gap-4"
                onSubmit={(event) => {
                    event.preventDefault()
                    void save()
                }}
            >
                <div>
                    <Field
                        label={t("entityUi.driveForm.name")}
                        tooltip={slug ? t("entityUi.driveForm.nameHelp", {slug}) : undefined}
                    >
                        <Input
                            autoFocus={!editing}
                            value={name}
                            onChange={(event) => onChangeName(event.target.value)}
                        />
                    </Field>
                    <SlugField
                        slug={slug}
                        name={name}
                        error={slugError}
                        onChange={
                            editing
                                ? undefined
                                : (next) => {
                                      setSlugTouched(true)
                                      // A space becomes a hyphen now: slugifyBase trims, so it
                                      // would drop one typed before the next word.
                                      setSlug(slugifyBase(next.replace(/\s/g, "-")))
                                      setSlugError(null)
                                  }
                        }
                    />
                </div>
                <Field label={t("entityUi.driveForm.description")} optional>
                    <Textarea
                        rows={2}
                        value={description}
                        onChange={(event) => setDescription(event.target.value)}
                    />
                </Field>
                {/* Enter in the name submits. */}
                <button type="submit" hidden aria-hidden tabIndex={-1} />
            </form>
        </FormDialog>
    )
}
