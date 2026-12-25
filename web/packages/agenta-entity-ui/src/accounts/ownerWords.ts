import {useCallback, type ComponentType} from "react"

import {useT} from "@agenta/i18n"
import accountsCatalog from "@agenta/i18n/catalogs/entityUi.accounts"
import type {OwnerKind} from "@agenta/shared/types"
import {Buildings, FolderSimple, User, type IconProps} from "@phosphor-icons/react"

/** Who owns a connection, narrow to wide: the person, the project, the organization. */
export const OWNER_ORDER: readonly OwnerKind[] = ["user", "project", "organization"]

/** One glyph per owner, wherever an owner is named (the Owner filter). */
export const OWNER_ICON: Record<OwnerKind, ComponentType<IconProps>> = {
    user: User,
    project: FolderSimple,
    organization: Buildings,
}

/** The owner's one word: Personal, Project, Organization. */
export const useOwnerWord = () => {
    const t = useT(accountsCatalog)
    return useCallback(
        (owner: OwnerKind) =>
            owner === "user"
                ? t("entityUi.accounts.ownerUser")
                : owner === "project"
                  ? t("entityUi.accounts.ownerProject")
                  : t("entityUi.accounts.ownerOrganization"),
        [t],
    )
}

/** The heading of a Connected list, named by the owner tab: "All connections", "Personal connections". */
export const useConnectionsHeading = () => {
    const t = useT(accountsCatalog)
    return useCallback(
        (owner: OwnerKind | "all") =>
            owner === "user"
                ? t("entityUi.accounts.connectionsUser")
                : owner === "project"
                  ? t("entityUi.accounts.connectionsProject")
                  : owner === "organization"
                    ? t("entityUi.accounts.connectionsOrganization")
                    : t("entityUi.accounts.connectionsAll"),
        [t],
    )
}
