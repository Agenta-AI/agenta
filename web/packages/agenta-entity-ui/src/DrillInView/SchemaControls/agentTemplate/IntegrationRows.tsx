/** The rows of the Integrations section: one per app or named account, then the agent's other tools. */
import {useToolIntegrationDetail} from "@agenta/entities/gatewayTool"
import {useT} from "@agenta/i18n"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import {humanizeActionKey} from "@agenta/shared/utils"
import {
    EmptyRow,
    IconTile,
    ListRow,
    type ListRowAction,
    type ListRowEnd,
    type RowBadge,
} from "@agenta/ui/composed"
import {useIsPanePhone} from "@agenta/ui/pane"
import {PlugsIcon, TrashIcon} from "@phosphor-icons/react"

import {ProviderLogo} from "../sectionGroups"
import {integrationRowIndices, integrationRowLabel, type IntegrationRow} from "../toolUtils"

import {describeTool} from "./itemDescriptors"
import {statusBadge, statusEnd, type ItemRowStatus, type ItemRowStatusTone} from "./statusBadge"

type ToolStatusFor = (item: unknown, index: number) => ItemRowStatus | undefined

const TONE_ORDER: Record<ItemRowStatusTone, number> = {invalid: 0, incomplete: 1, edited: 2, new: 3}

/** The worst status of an app's entries, and how many of them share it. */
export function rollupRowStatus(
    tools: readonly unknown[],
    indices: readonly number[],
    statusFor: ToolStatusFor,
): {status: ItemRowStatus; count: number} | null {
    let worst: {status: ItemRowStatus; count: number} | null = null
    for (const index of indices) {
        const status = statusFor(tools[index], index)
        if (!status) continue
        const order: number = worst ? TONE_ORDER[status.tone] - TONE_ORDER[worst.status.tone] : -1
        if (order < 0) worst = {status, count: 1}
        else if (worst && order === 0) worst = {status: worst.status, count: worst.count + 1}
    }
    return worst
}

/** The app's name as its card writes it ("Zendesk", not "zendesk"). */
export function IntegrationName({slug}: {slug: string}) {
    const {integration} = useToolIntegrationDetail(slug)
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
            {integrationRows.map((row) => (
                <IntegrationListRow
                    key={`${row.provider}:${row.integration}:${row.account ?? ""}`}
                    row={row}
                    rollup={rollupRowStatus(tools, integrationRowIndices(row), statusFor)}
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
    row,
    rollup,
    onOpen,
    onRemove,
}: {
    row: IntegrationRow
    rollup: ReturnType<typeof rollupRowStatus>
    onOpen?: () => void
    onRemove?: () => void
}) {
    const t = useT(configItemsCatalog)
    const phone = useIsPanePhone()
    const {integration} = useToolIntegrationDetail(row.integration)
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
    const oldFormat: RowBadge | undefined =
        row.legacyIndices.length > 0
            ? {kind: "status", tone: "default", label: t("entityUi.configItems.oldFormatTag")}
            : undefined
    return (
        <ListRow
            mark={
                <IconTile>
                    <ProviderLogo logo={integration?.logo ?? null} size={16} />
                </IconTile>
            }
            title={name}
            {...removableRow(
                statusBadge(status) ?? oldFormat,
                onRemove &&
                    !phone && {
                        label: t("entityUi.configItems.removeName", {name}),
                        onSelect: onRemove,
                    },
            )}
            {...(onOpen ? {onOpen} : {disabledReason: t("entityUi.configItems.noBridge")})}
        />
    )
}

/** A row's badge and its bin: the bin takes the badge's place on hover and focus. */
export const removableRow = (
    badge: RowBadge | undefined,
    remove: {label: string; onSelect: () => void} | false | undefined,
): {end?: ListRowEnd; actions?: ListRowAction[]} => {
    const action = remove ? {key: "remove", icon: <TrashIcon />, ...remove} : undefined
    return badge
        ? {end: {kind: "badge", badge, hoverAction: action}}
        : {actions: action ? [action] : undefined}
}
