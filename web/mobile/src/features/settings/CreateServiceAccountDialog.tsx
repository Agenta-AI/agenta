import {useState} from "react"

import type {ServiceAccountInput} from "@agenta/entities/serviceAccount"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsMemberRolesCatalog from "@agenta/i18n/catalogs/settings.memberRoles"
import settingsServiceAccountsCatalog from "@agenta/i18n/catalogs/settings.serviceAccounts"
import {serverErrorMessage} from "@agenta/shared/utils"
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
    Textarea,
} from "@agenta/ui/ui"

import {memberRoleLabel} from "./MemberRoleCell"
import {RolesLoadFailed} from "./RolesLoadFailed"
import {useServiceAccountRoles} from "./useServiceAccountRoles"

/** "Create service account": a name, an optional description and a role. */
export const CreateServiceAccountDialog = ({
    open,
    projectId,
    onClose,
    onCreate,
}: {
    open: boolean
    projectId: string
    onClose: () => void
    /** Throws when the API refuses; the dialog stays open and says why. */
    onCreate: (input: ServiceAccountInput) => Promise<void>
}) => {
    const t = useT(commonCatalog, settingsMemberRolesCatalog, settingsServiceAccountsCatalog)
    const offered = useServiceAccountRoles(projectId, open)
    const [name, setName] = useState("")
    const [description, setDescription] = useState("")
    const [role, setRole] = useState("")
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const close = () => {
        setName("")
        setDescription("")
        setRole("")
        setError(null)
        onClose()
    }

    const submit = async () => {
        setBusy(true)
        setError(null)
        try {
            await onCreate({
                name: name.trim(),
                description: description.trim() || null,
                role,
            })
            setName("")
            setDescription("")
            setRole("")
        } catch (cause) {
            setError(serverErrorMessage(cause) ?? t("common.thatDidNotWork"))
        } finally {
            setBusy(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={(next) => (next || busy ? undefined : close())}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("settings.serviceAccounts.createAccount")}</DialogTitle>
                    <DialogDescription>
                        {t("settings.serviceAccounts.createDescription")}
                    </DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault()
                        if (name.trim() && role && !busy) void submit()
                    }}
                >
                    <label className="flex flex-col gap-1.5">
                        <span className="text-label font-medium">{t("common.name")}</span>
                        <Input
                            autoFocus
                            value={name}
                            maxLength={255}
                            onChange={(event) => setName(event.target.value)}
                            placeholder={t("settings.serviceAccounts.namePlaceholder")}
                        />
                    </label>
                    <label className="flex flex-col gap-1.5">
                        <span className="text-label font-medium">
                            {t("settings.serviceAccounts.descriptionLabel")}
                        </span>
                        <Textarea
                            value={description}
                            maxLength={1024}
                            rows={2}
                            onChange={(event) => setDescription(event.target.value)}
                            placeholder={t("settings.serviceAccounts.descriptionPlaceholder")}
                        />
                    </label>
                    <div className="flex flex-col gap-1.5">
                        <span className="text-label font-medium">{t("common.role")}</span>
                        <Select
                            value={role}
                            onValueChange={setRole}
                            disabled={offered.loading || offered.failed}
                        >
                            <SelectTrigger className="w-full" aria-label={t("common.role")}>
                                <SelectValue placeholder={t("common.role")} />
                            </SelectTrigger>
                            <SelectContent>
                                {offered.roles.map((entry) => (
                                    <SelectItem key={entry} value={entry}>
                                        {memberRoleLabel(entry, t)}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        {offered.failed ? (
                            <RolesLoadFailed onRetry={offered.retry} />
                        ) : (
                            <span className="text-meta text-muted-foreground">
                                {t("settings.serviceAccounts.roleHint")}
                            </span>
                        )}
                    </div>
                    {error ? (
                        <p role="alert" className="m-0 text-body text-destructive">
                            {error}
                        </p>
                    ) : null}
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={close} disabled={busy}>
                            {t("common.cancel")}
                        </Button>
                        <Button type="submit" disabled={!name.trim() || !role || busy}>
                            {busy ? t("common.working") : t("common.create")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}
