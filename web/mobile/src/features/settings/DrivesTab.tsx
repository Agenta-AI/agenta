import {useState} from "react"

import {archiveMount} from "@agenta/entities/drive"
import {type Mount} from "@agenta/entities/session"
import {DriveFormDialog} from "@agenta/entity-ui/drive"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsDrivesTabCatalog from "@agenta/i18n/catalogs/settings.drivesTab"
import {DriveTable} from "@agenta/settings-ui"
import {message} from "@agenta/ui/app-message"
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    Button,
} from "@agenta/ui/ui"
import {useRouter} from "next/router"

import {drivePageUrl} from "@/lib/context"

import {useProjectPermission} from "../context/useProjectPermission"
import {useBindWorkspaceMembers} from "../members/useBindWorkspaceMembers"

import type {SettingsTabProps} from "./settingsTabProps"

/** The form's target: a new drive, a drive to edit, or closed. */
type FormTarget = {mount: Mount | null} | null

/**
 * Mobile binding: the shared drive table, with create and edit in one dialog and archive behind a
 * confirm. `edit_mounts` decides whether the writes show.
 */
export const DrivesTab = ({workspaceId, projectId}: SettingsTabProps) => {
    const t = useT(settingsDrivesTabCatalog, commonCatalog)
    const router = useRouter()
    // "Created by" names people from the workspace's members.
    useBindWorkspaceMembers()
    const canEdit = useProjectPermission(projectId, "edit_mounts")
    const [form, setForm] = useState<FormTarget>(null)
    const [archiving, setArchiving] = useState<Mount | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const open = (mount: Mount) => {
        if (mount.slug) void router.push(drivePageUrl({workspaceId, projectId}, mount.slug))
    }
    const closeArchive = () => {
        setError(null)
        setArchiving(null)
    }
    const archive = async () => {
        if (!archiving) return
        setBusy(true)
        setError(null)
        try {
            await archiveMount({projectId, mountId: archiving.id})
            message.success(t("settings.drivesTab.archived"))
            setArchiving(null)
        } catch {
            setError(t("settings.drivesTab.archiveFailed"))
        } finally {
            setBusy(false)
        }
    }

    return (
        <>
            <DriveTable
                onOpen={open}
                onCreate={canEdit ? () => setForm({mount: null}) : undefined}
                onEdit={canEdit ? (mount) => setForm({mount}) : undefined}
                onArchive={canEdit ? setArchiving : undefined}
            />
            {form ? (
                <DriveFormDialog
                    key={form.mount?.id ?? "new"}
                    mount={form.mount}
                    onSaved={() =>
                        message.success(
                            t(
                                form.mount
                                    ? "settings.drivesTab.saved"
                                    : "settings.drivesTab.created",
                            ),
                        )
                    }
                    onClosed={() => setForm(null)}
                />
            ) : null}
            <AlertDialog
                open={Boolean(archiving)}
                onOpenChange={(next) => {
                    if (!next && !busy) closeArchive()
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            {t("settings.drivesTab.archiveTitle", {
                                name: archiving?.name || archiving?.slug || "",
                            })}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            {t("settings.drivesTab.archiveBody")}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    {error ? <p className="m-0 text-body text-destructive">{error}</p> : null}
                    <AlertDialogFooter>
                        <AlertDialogCancel asChild>
                            <Button variant="outline" disabled={busy} onClick={closeArchive}>
                                {t("common.cancel")}
                            </Button>
                        </AlertDialogCancel>
                        <AlertDialogAction asChild>
                            <Button
                                variant="destructive"
                                disabled={busy}
                                onClick={(event) => {
                                    event.preventDefault()
                                    void archive()
                                }}
                            >
                                {busy ? t("common.working") : t("common.archive")}
                            </Button>
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    )
}
