import {useMemo, type ReactNode} from "react"

import {formatLocale, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsApiKeysCatalog from "@agenta/i18n/catalogs/settings.apiKeys"
import {getSettingsSidebarIcon, type ApiKeyRow} from "@agenta/settings"
import {LoadError, StatusIndicator} from "@agenta/ui/components/presentational"
import {formatListDateTime, ListTable, type ListTableColumn} from "@agenta/ui/list-table"
import {Button} from "@agenta/ui/ui"
import {Plus, Prohibit} from "@phosphor-icons/react"

import {SettingsPageActions} from "./SettingsPageShell"
import {hoverableRow} from "./shared/hoverableRow"
import {SettingsEmpty} from "./shared/SettingsEmpty"
import {SettingsRowMenu} from "./shared/SettingsRowMenu"
import {usePhoneColumns} from "./shared/usePhoneColumns"

export interface ApiKeysPageProps {
    rows: ApiKeyRow[]
    listing: boolean
    /** The list did not load: an error with Try again, never "no keys yet". */
    failed?: boolean
    onRetry?: () => void
    creating: boolean
    canEdit: boolean
    onCreate: () => void
    onDelete: (row: ApiKeyRow) => void
    /**
     * `personal`: the caller's own keys. `service`: one service account's keys, with no last
     * use (the service key items carry none).
     */
    variant?: "personal" | "service"
    /** The service variant's empty state: one quiet row. */
    empty?: {title: ReactNode; description: ReactNode}
    /** Above the table: the migration notice. */
    notice?: ReactNode
}

const columnsFor = (
    t: ReturnType<typeof useT>,
    variant: ApiKeysPageProps["variant"],
): ListTableColumn[] =>
    variant === "service"
        ? [
              {key: "prefix", label: t("settings.apiKeys.apiKey"), width: "minmax(0,2fr)"},
              {key: "created_at", label: t("common.created"), width: "minmax(0,1fr)"},
              {key: "expires_at", label: t("settings.apiKeys.expires"), width: "minmax(0,1.4fr)"},
              {key: "actions", label: t("common.actions"), srOnly: true, width: "32px"},
          ]
        : [
              {key: "prefix", label: t("settings.apiKeys.apiKey"), width: "minmax(0,2fr)"},
              {key: "created_at", label: t("common.created"), width: "minmax(0,1fr)"},
              {key: "expires_at", label: t("settings.apiKeys.expires"), width: "minmax(0,1fr)"},
              {
                  key: "last_used_at",
                  label: t("settings.apiKeys.lastUsed"),
                  width: "minmax(0,1.4fr)",
              },
              {key: "actions", label: t("common.actions"), srOnly: true, width: "32px"},
          ]
const PHONE_KEYS = ["prefix", "expires_at", "actions"]

const ExpiresCell = ({value}: {value?: string | null}) => {
    const t = useT(commonCatalog, settingsApiKeysCatalog)
    const date = value ? new Date(value) : null
    if (!date) return <span className="text-muted-foreground">{t("settings.apiKeys.never")}</span>
    return date < new Date() ? (
        <StatusIndicator tone="error" label={t("settings.apiKeys.expired")} />
    ) : (
        <span>{formatListDateTime(date, formatLocale())}</span>
    )
}

/**
 * A key table: the prefix, when it was made, when it expires, when it was last used.
 *
 * Purely a view: the list and the verbs come from `useApiKeys` or `useServiceAccountKeys`, so a
 * host adds only its own revoke confirm and one-time reveal of a new key.
 */
export const ApiKeysPage = ({
    rows,
    listing,
    failed = false,
    onRetry,
    creating,
    canEdit,
    onCreate,
    onDelete,
    variant = "personal",
    empty,
    notice,
}: ApiKeysPageProps) => {
    const t = useT(commonCatalog, settingsApiKeysCatalog)
    const {columns, shows} = usePhoneColumns(
        useMemo(() => columnsFor(t, variant), [t, variant]),
        PHONE_KEYS,
    )

    const create = (primary: boolean) =>
        canEdit ? (
            <Button
                variant={primary ? "default" : "outline"}
                disabled={creating || listing}
                onClick={onCreate}
            >
                <Plus size={14} />
                {t("settings.apiKeys.createKey")}
            </Button>
        ) : null

    if (failed) {
        return (
            <section className="flex flex-col gap-4">
                <SettingsPageActions>{create(true)}</SettingsPageActions>
                {notice}
                <LoadError
                    title={t("settings.apiKeys.loadError")}
                    description=""
                    onRetry={onRetry}
                />
            </section>
        )
    }

    return (
        <section className="flex flex-col gap-4">
            <SettingsPageActions>{create(true)}</SettingsPageActions>
            {notice}
            <ListTable<ApiKeyRow>
                columns={columns}
                minWidth={0}
                groups={[{key: "keys", label: null, rows}]}
                wrapRow={hoverableRow}
                rowKey={(record) => record.key}
                loading={listing && rows.length === 0}
                hideHeader={!listing && rows.length === 0}
                empty={
                    empty ? (
                        <SettingsEmpty
                            compact
                            icon={getSettingsSidebarIcon("apiKeys")}
                            title={empty.title}
                            description={empty.description}
                            action={create(false)}
                        />
                    ) : (
                        <SettingsEmpty
                            icon={getSettingsSidebarIcon("apiKeys")}
                            title={t("settings.apiKeys.emptyTitle")}
                            description={t("settings.apiKeys.emptyDescription")}
                            action={create(false)}
                        />
                    )
                }
                renderRow={(record) => (
                    <>
                        <span className="truncate text-code">{record.prefix.padEnd(20, "•")}</span>
                        {shows("created_at") ? (
                            <span className="truncate">
                                {formatListDateTime(record.created_at, formatLocale())}
                            </span>
                        ) : null}
                        <ExpiresCell value={record.expires_at} />
                        {variant === "personal" && shows("last_used_at") ? (
                            <span className="truncate text-muted-foreground">
                                {record.last_used_at
                                    ? formatListDateTime(record.last_used_at, formatLocale())
                                    : t("settings.apiKeys.neverUsed")}
                            </span>
                        ) : null}
                        <SettingsRowMenu
                            label={t("settings.apiKeys.keyActions")}
                            items={[
                                {
                                    key: "revoke",
                                    label: t("settings.apiKeys.revokeKey"),
                                    icon: <Prohibit size={14} />,
                                    danger: true,
                                    hidden: !canEdit,
                                    onClick: () => onDelete(record),
                                },
                            ]}
                        />
                    </>
                )}
            />
        </section>
    )
}
