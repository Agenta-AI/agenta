import {useActorName, workspaceMembersAtom} from "@agenta/entities/shared/user"
import {useT} from "@agenta/i18n"
import settingsServiceAccountsCatalog from "@agenta/i18n/catalogs/settings.serviceAccounts"
import {useAtomValue} from "jotai"

import {NameAvatar} from "./NameAvatar"

/** Who made a row: a member or a service account by name, or "Removed" once the list has loaded. */
export const ActorCell = ({actorId}: {actorId?: string | null}) => {
    const t = useT(settingsServiceAccountsCatalog)
    const name = useActorName(actorId)
    const membersLoaded = useAtomValue(workspaceMembersAtom).length > 0
    if (name) {
        return (
            <span className="flex min-w-0 items-center gap-2">
                <NameAvatar name={name} className="size-5 rounded-sm text-caption" />
                <span className="truncate" title={name}>
                    {name}
                </span>
            </span>
        )
    }
    if (!actorId || !membersLoaded) return null
    return (
        <span className="w-fit rounded-sm bg-secondary px-1.5 py-0.5 text-caption text-muted-foreground">
            {t("settings.serviceAccounts.removed")}
        </span>
    )
}
