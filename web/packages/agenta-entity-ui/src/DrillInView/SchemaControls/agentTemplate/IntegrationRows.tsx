/** The rows of the Integrations section: one per app or named account, then the agent's other tools. */
import {useToolIntegrationDetail} from "@agenta/entities/gatewayTool"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import {humanizeActionKey} from "@agenta/shared/utils"
import {EmptyRow, IconTile, ListRow, RowBadgeView, type ListRowAction} from "@agenta/ui/composed"
import {useIsPanePhone} from "@agenta/ui/pane"
import {PlugsIcon, TrashIcon} from "@phosphor-icons/react"

import {ProviderLogo} from "../sectionGroups"
import {integrationRowIndices, integrationRowLabel, type IntegrationRow} from "../toolUtils"

import {describeTool} from "./itemDescriptors"
import {LoadingNames, LoadingRow} from "./sections/loadingRows"
import {statusEnd, worstStatus, type ItemRowStatus} from "./statusBadge"

type ToolStatusFor = (item: unknown, index: number) => ItemRowStatus | undefined

/** The app's name as its card writes it ("Zendesk", not "zendesk"). */
export function IntegrationName({slug}: {slug: string}) {
    const {integration, isLoading} = useToolIntegrationDetail(slug)
    if (isLoading) return <LoadingNames />
    return <>{integration?.name || humanizeActionKey(slug)}</>
}

export interface IntegrationRowsProps {
    tools: readonly unknown[]
    integrationRows: IntegrationRow[]
    /** Function and built-in tools, by their place in `tools`. */
    otherTools: readonly number[]
    disabled: boolean
    statusFor: ToolStatusFor
    /** Absent when the host has no integrations. */
    onOpenIntegration?: (row: IntegrationRow) => void
    onRemoveIntegration: (row: IntegrationRow) => void
    onOpenTool: (index: number, item: unknown) => void
}

export function IntegrationRows({
    tools,
    integrationRows,
    otherTools,
    disabled,
    statusFor,
    onOpenIntegration,
    onRemoveIntegration,
    onOpenTool,
}: IntegrationRowsProps) {
    const t = useT(configItemsCatalog)
    if (integrationRows.length + otherTools.length === 0)
        return (
            <EmptyRow
                icon={<PlugsIcon />}
                docsHref="https://docs.agenta.ai/concepts/tools-and-integrations#built-in-integrations-connect-common-apps"
            >
                {t("entityUi.configItems.noIntegrationsYet")}
            </EmptyRow>
        )
    return (
        <>
            {integrationRows.map((row, position) => (
                <IntegrationListRow
                    key={`${row.provider}:${row.integration}:${row.account ?? ""}`}
                    index={position}
                    row={row}
                    rollup={worstStatus(
                        integrationRowIndices(row).map((index) => statusFor(tools[index], index)),
                    )}
                    onOpen={onOpenIntegration && (() => onOpenIntegration(row))}
                    onRemove={disabled ? undefined : () => onRemoveIntegration(row)}
                />
            ))}
            {otherTools.map((index) => {
                const {name, icon} = describeTool(tools[index])
                return (
                    <ListRow
                        key={`tool-${index}`}
                        mark={<IconTile>{icon}</IconTile>}
                        title={name}
                        end={statusEnd(statusFor(tools[index], index))}
                        onOpen={() => onOpenTool(index, tools[index])}
                    />
                )
            })}
        </>
    )
}

function IntegrationListRow({
    index,
    row,
    rollup,
    onOpen,
    onRemove,
}: {
    index: number
    row: IntegrationRow
    rollup: ReturnType<typeof worstStatus>
    onOpen?: () => void
    onRemove?: () => void
}) {
    const t = useT(commonCatalog, configItemsCatalog)
    const phone = useIsPanePhone()
    const {integration, isLoading} = useToolIntegrationDetail(row.integration)
    if (isLoading) return <LoadingRow index={index} label={t("common.loading")} />
    const name = integrationRowLabel(
        integration?.name || humanizeActionKey(row.integration) || t("entityUi.configItems.other"),
        row.account,
    )
    const status: ItemRowStatus | undefined = rollup
        ? {
              ...rollup.status,
              tooltip:
                  rollup.count > 1
                      ? t("entityUi.configItems.entriesOpenIntegration", {count: rollup.count})
                      : rollup.status.tooltip,
              // A phone has no tooltip, so the badge gives the reason itself.
              label: (phone && rollup.status.reason) || rollup.status.label,
          }
        : undefined
    return (
        <ListRow
            mark={
                <IconTile>
                    <ProviderLogo logo={integration?.logo ?? null} size={16} />
                </IconTile>
            }
            title={name}
            titleChip={
                row.legacyIndices.length > 0 ? (
                    <RowBadgeView
                        badge={{
                            kind: "status",
                            tone: "default",
                            label: t("entityUi.configItems.oldFormatTag"),
                        }}
                    />
                ) : undefined
            }
            end={statusEnd(status)}
            // On a phone the row's view removes it; a row with no view keeps its bin.
            actions={
                onRemove && !(phone && onOpen)
                    ? [removeAction(t("entityUi.configItems.removeName", {name}), onRemove)]
                    : undefined
            }
            {...(onOpen ? {onOpen} : {disabledReason: t("entityUi.configItems.noBridge")})}
        />
    )
}

/** The bin of a row. */
export const removeAction = (label: string, onSelect: () => void): ListRowAction => ({
    key: "remove",
    icon: <TrashIcon />,
    label,
    onSelect,
})
