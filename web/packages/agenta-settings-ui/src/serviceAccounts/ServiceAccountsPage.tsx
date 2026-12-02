import {useMemo, type ReactNode} from "react"

import type {ServiceAccount} from "@agenta/entities/serviceAccount"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsServiceAccountsCatalog from "@agenta/i18n/catalogs/settings.serviceAccounts"
import {getSettingsSidebarIcon} from "@agenta/settings"
import {LoadError} from "@agenta/ui/components/presentational"
import {ListTable, type ListTableColumn} from "@agenta/ui/list-table"
import {Button} from "@agenta/ui/ui"
import {ArrowRight, Plus, Trash} from "@phosphor-icons/react"

import {SettingsPageActions} from "../SettingsPageShell"
import {ActorCell} from "../shared/ActorCell"
import {SettingsEmpty} from "../shared/SettingsEmpty"
import {SettingsRowMenu} from "../shared/SettingsRowMenu"
import {usePhoneColumns} from "../shared/usePhoneColumns"

import {formatDay} from "./formatDay"
import {ServiceAccountIcon} from "./ServiceAccountIcon"

type AccountRow = ServiceAccount & {key: string}

export interface ServiceAccountsPageProps {
    accounts: ServiceAccount[]
    loading: boolean
    failed: boolean
    onRetry: () => void
    /** `edit_service_accounts`: create and delete. Without it the list is read only. */
    canEdit: boolean
    onCreate: () => void
    onOpen: (account: ServiceAccount) => void
    onDelete: (account: ServiceAccount) => void
    /** "developer" to "Developer"; the host owns the role names. */
    roleLabel: (role: string) => string
    /** Above the table: the migration notice. */
    notice?: ReactNode
}

const PHONE_KEYS = ["name", "role", "actions"]

/** The project's service accounts, newest first: name, role, keys, who made it and when. */
export const ServiceAccountsPage = ({
    accounts,
    loading,
    failed,
    onRetry,
    canEdit,
    onCreate,
    onOpen,
    onDelete,
    roleLabel,
    notice,
}: ServiceAccountsPageProps) => {
    const t = useT(commonCatalog, settingsServiceAccountsCatalog)
    const {columns, shows} = usePhoneColumns(
        useMemo<ListTableColumn[]>(
            () => [
                {key: "name", label: t("common.name"), width: "minmax(0,2.2fr)"},
                {key: "role", label: t("common.role"), width: "minmax(0,1fr)"},
                {key: "keys", label: t("settings.serviceAccounts.keys"), width: "minmax(0,0.5fr)"},
                {
                    key: "created_by",
                    label: t("settings.serviceAccounts.createdBy"),
                    width: "minmax(0,1.4fr)",
                },
                {key: "created_at", label: t("common.created"), width: "minmax(0,1fr)"},
                {key: "actions", label: t("common.actions"), srOnly: true, width: "32px"},
            ],
            [t],
        ),
        PHONE_KEYS,
    )
    const rows = useMemo<AccountRow[]>(
        () => accounts.map((account) => ({...account, key: account.id})),
        [accounts],
    )

    const create = (primary: boolean) =>
        canEdit ? (
            <Button variant={primary ? "default" : "outline"} disabled={loading} onClick={onCreate}>
                <Plus size={14} />
                {t("settings.serviceAccounts.createAccount")}
            </Button>
        ) : null

    return (
        <section className="flex flex-col gap-4">
            <SettingsPageActions>{create(true)}</SettingsPageActions>
            {notice}
            {failed ? (
                <LoadError
                    title={t("settings.serviceAccounts.loadError")}
                    description=""
                    onRetry={onRetry}
                />
            ) : (
                <ListTable<AccountRow>
                    columns={columns}
                    minWidth={0}
                    groups={[{key: "accounts", label: null, rows}]}
                    rowKey={(record) => record.key}
                    onOpenRow={onOpen}
                    loading={loading && rows.length === 0}
                    hideHeader={!loading && rows.length === 0}
                    empty={
                        <SettingsEmpty
                            icon={getSettingsSidebarIcon("serviceAccounts")}
                            title={t("settings.serviceAccounts.emptyTitle")}
                            description={t("settings.serviceAccounts.emptyDescription")}
                            action={create(false)}
                        />
                    }
                    renderRow={(record) => (
                        <>
                            <span className="flex min-w-0 items-center gap-2.5">
                                <ServiceAccountIcon />
                                <span className="flex min-w-0 flex-col">
                                    <span className="truncate" title={record.name}>
                                        {record.name}
                                    </span>
                                    {record.description ? (
                                        <span
                                            className="truncate text-meta text-muted-foreground"
                                            title={record.description}
                                        >
                                            {record.description}
                                        </span>
                                    ) : null}
                                </span>
                            </span>
                            <span className="truncate">{roleLabel(record.role)}</span>
                            {shows("keys") ? <span>{record.key_count}</span> : null}
                            {shows("created_by") ? (
                                <span className="flex min-w-0">
                                    <ActorCell actorId={record.created_by_id} />
                                </span>
                            ) : null}
                            {shows("created_at") ? (
                                <span className="truncate text-muted-foreground">
                                    {formatDay(record.created_at)}
                                </span>
                            ) : null}
                            {/* Read only, the row itself opens the account; the menu adds only edits. */}
                            {canEdit ? (
                                <SettingsRowMenu
                                    label={t("settings.serviceAccounts.accountActions")}
                                    items={[
                                        {
                                            key: "open",
                                            label: t("common.open"),
                                            icon: <ArrowRight size={14} />,
                                            onClick: () => onOpen(record),
                                        },
                                        {
                                            key: "delete",
                                            label: t("settings.serviceAccounts.deleteAccount"),
                                            icon: <Trash size={14} />,
                                            danger: true,
                                            onClick: () => onDelete(record),
                                        },
                                    ]}
                                />
                            ) : (
                                <span />
                            )}
                        </>
                    )}
                />
            )}
        </section>
    )
}
