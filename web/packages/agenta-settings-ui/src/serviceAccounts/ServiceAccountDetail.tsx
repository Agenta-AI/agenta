import type {ReactNode} from "react"

import type {ServiceAccount} from "@agenta/entities/serviceAccount"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsServiceAccountsCatalog from "@agenta/i18n/catalogs/settings.serviceAccounts"
import {Button} from "@agenta/ui/ui"

import {ActorCell} from "../shared/ActorCell"

import {formatDay} from "./formatDay"

export interface ServiceAccountDetailProps {
    account: ServiceAccount
    /** The role: a picker for a reader who may change it, else its name. */
    role: ReactNode
    /** The key table (`ApiKeysPage`, service variant). */
    keys: ReactNode
    canEdit: boolean
    onDelete: () => void
}

const Fact = ({label, children}: {label: ReactNode; children: ReactNode}) => (
    <div className="flex min-w-0 flex-col gap-1">
        <span className="text-meta text-muted-foreground">{label}</span>
        <span className="flex min-h-7 min-w-0 items-center">{children}</span>
    </div>
)

/** One service account: its facts, its keys and, for a reader who may, the delete row. */
export const ServiceAccountDetail = ({
    account,
    role,
    keys,
    canEdit,
    onDelete,
}: ServiceAccountDetailProps) => {
    const t = useT(commonCatalog, settingsServiceAccountsCatalog)
    return (
        <section className="flex flex-col">
            <div className="mb-6 flex flex-wrap gap-x-10 gap-y-3 border-0 border-b border-solid border-border-muted pb-5">
                <Fact label={t("common.role")}>{role}</Fact>
                <Fact label={t("settings.serviceAccounts.createdBy")}>
                    <ActorCell actorId={account.created_by_id} />
                </Fact>
                <Fact label={t("common.created")}>{formatDay(account.created_at)}</Fact>
            </div>
            <h2 className="m-0 mb-2 text-title text-foreground">
                {t("settings.serviceAccounts.keys")}
            </h2>
            {keys}
            {canEdit ? (
                <div className="mt-10 flex flex-wrap items-center justify-between gap-4 border-0 border-t border-solid border-border-muted pt-5">
                    <div className="flex flex-col">
                        <span className="font-medium">
                            {t("settings.serviceAccounts.deleteAccount")}
                        </span>
                        <span className="text-muted-foreground">
                            {t("settings.serviceAccounts.dangerText")}
                        </span>
                    </div>
                    <Button variant="outline" className="text-destructive" onClick={onDelete}>
                        {t("settings.serviceAccounts.deleteAccount")}
                    </Button>
                </div>
            ) : null}
        </section>
    )
}
