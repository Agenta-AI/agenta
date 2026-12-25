import {useState} from "react"

import {
    isConnectionActive,
    useTriggerCatalogIntegrations,
    useTriggerConnectionsQuery,
} from "@agenta/entities/gatewayTrigger"
import {TriggerConnectDialog} from "@agenta/entity-ui/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import triggerConnectCatalog from "@agenta/i18n/catalogs/entityUi.triggerConnect"
import {IconTile, ItemHero, SearchInput} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {Button, SkeletonBlock} from "@agenta/ui/ui"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {Plus} from "@phosphor-icons/react"

import {AppIcon} from "../pickers/AppIcon"
import {EventList} from "../pickers/EventList"
import type {EventSelection} from "../pickers/EventPickerPanel"
import {useEventSearch} from "../pickers/useEventSearch"

import type {TriggerAppViewParams} from "./triggerCatalogViews"

const TriggerAppViewBody = ({
    params: {integration, connectionId},
    nav,
}: ViewProps<TriggerAppViewParams, EventSelection>) => {
    const t = useT(triggerConnectCatalog, automationsEditorCatalog)
    useViewTitle(integration.name)
    const {connections, isLoading} = useTriggerConnectionsQuery()
    const {integrations} = useTriggerCatalogIntegrations()
    const [search, setSearch] = useEventSearch()
    const [connecting, setConnecting] = useState(false)
    // The account Connect made, or the one the row named, else the app's first.
    const [added, setAdded] = useState<string | null>(null)
    const accounts = connections.filter(
        (connection) =>
            connection.integration_key === integration.key && isConnectionActive(connection),
    )
    const account = accounts.find(({id}) => id === (added ?? connectionId)) ?? accounts[0]
    const placeholder = t("automations.editor.searchAppEvents", {app: integration.name})

    return (
        <PaneBody>
            <ItemHero
                mark={
                    <IconTile size={40}>
                        <AppIcon logo={integration.logo} label={integration.name} />
                    </IconTile>
                }
                title={integration.name}
                actions={
                    isLoading ? (
                        <SkeletonBlock className="h-control-sm w-24" />
                    ) : account ? (
                        <Button variant="ghost" size="compact" onClick={() => setConnecting(true)}>
                            <Plus aria-hidden data-icon="inline-start" />
                            {t("entityUi.triggerConnect.addAccount")}
                        </Button>
                    ) : (
                        <Button size="compact" onClick={() => setConnecting(true)}>
                            {t("entityUi.triggerConnect.connect")}
                        </Button>
                    )
                }
            />
            <SearchInput
                value={search}
                onValueChange={setSearch}
                placeholder={placeholder}
                aria-label={placeholder}
            />
            <EventList
                integrationKey={integration.key}
                appLabel={integration.name}
                search={search}
                blockedReason={
                    account || isLoading
                        ? undefined
                        : t("entityUi.triggerConnect.connectFirst", {name: integration.name})
                }
                onPick={({key}) => {
                    if (!account?.id) return
                    nav.finish({
                        connectionId: account.id,
                        eventKey: key,
                        triggerConfig: undefined,
                    })
                }}
            />
            {connecting ? (
                <TriggerConnectDialog
                    integration={{
                        ...integration,
                        authSchemes:
                            integrations.find(({key}) => key === integration.key)?.auth_schemes ??
                            [],
                    }}
                    onClose={() => setConnecting(false)}
                    onConnected={(id) => {
                        setConnecting(false)
                        setAdded(id)
                    }}
                />
            ) : null}
        </PaneBody>
    )
}

export default TriggerAppViewBody
