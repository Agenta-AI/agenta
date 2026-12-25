import type {ReactNode} from "react"

import {
    isConnectionActive,
    isConnectionValid,
    useToolConnectionsQuery,
    useToolIntegrationDetail,
    type ToolConnection,
} from "@agenta/entities/gatewayTool"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import integrationDrawerCatalog from "@agenta/i18n/catalogs/entityUi.integrationDrawer"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import {IconTile, ItemHero} from "@agenta/ui/composed"
import {useIsPanePhone} from "@agenta/ui/pane"
import {Badge} from "@agenta/ui/ui"

import {ProviderLogo} from "../../sectionGroups"
import {
    findTargetConnection,
    integrationRowLabel,
    type GatewayConnectionTarget,
} from "../../toolUtils"

/** What needs attention: the words of the hero's one badge. */
type IntegrationProblem =
    | "old_format"
    | "not_connected"
    | "inactive"
    | "pending"
    | {reason: string}
    | null

const connectionProblem = (connection: ToolConnection): "inactive" | "pending" | null =>
    !isConnectionActive(connection) ? "inactive" : isConnectionValid(connection) ? null : "pending"

export interface IntegrationHeroProps {
    target: GatewayConnectionTarget
    /** The project's connection it runs under; empty for each person's own. */
    connectionSlug: string
    /** Its tools are saved one by one, so it has no permissions to show. */
    oldFormat: boolean
    /** Each person's own account, and the viewer has none. */
    noOwnAccount: boolean
    /** The needs-setup check: its words, null when nothing is wrong, undefined until it answers. */
    attention: string | null | undefined
}

/** The head of an integration's view: the app, and a badge only when something is wrong. */
export function IntegrationHero({
    target,
    connectionSlug,
    oldFormat,
    noOwnAccount,
    attention,
}: IntegrationHeroProps) {
    const t = useT(integrationViewsCatalog, integrationDrawerCatalog, commonCatalog)
    const phone = useIsPanePhone()
    const {integration} = useToolIntegrationDetail(target.integration)
    const {connections, isLoading, failed} = useToolConnectionsQuery()
    const connection = findTargetConnection(connections, target, connectionSlug)
    // A read that failed says nothing about the connection.
    const missing = Boolean(connectionSlug) && !isLoading && !failed && !connection

    const problem: IntegrationProblem = oldFormat
        ? "old_format"
        : noOwnAccount || missing
          ? "not_connected"
          : attention
            ? {reason: attention}
            : attention === undefined && connection
              ? connectionProblem(connection)
              : null
    // The phone's header has the name already.
    if (phone && !problem) return null

    let badge: ReactNode = null
    if (problem === "old_format") badge = <Badge>{t("entityUi.integrationViews.oldFormat")}</Badge>
    else if (problem !== null)
        badge = (
            <Badge variant="warning">
                {problem === "not_connected"
                    ? t("common.notConnected")
                    : problem === "inactive"
                      ? t("entityUi.integrationDrawer.inactive")
                      : problem === "pending"
                        ? t("entityUi.integrationDrawer.pending")
                        : problem.reason}
            </Badge>
        )
    return (
        <ItemHero
            mark={
                <IconTile size={40}>
                    <ProviderLogo logo={integration?.logo ?? null} size={20} />
                </IconTile>
            }
            title={integrationRowLabel(integration?.name || target.integration, target.account)}
            status={badge}
        />
    )
}
