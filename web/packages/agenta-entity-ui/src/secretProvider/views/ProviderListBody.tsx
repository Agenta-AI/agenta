/** The Model providers list: Agenta's own models, the subscriptions, then the API keys. */
import {useMemo} from "react"

import {
    buildModelProviderList,
    organizationProviderConnectionsAtom,
    providerConnectionsAtom,
    vaultSecretsQueryAtom,
    type ProviderConnection,
} from "@agenta/entities/secret"
import {builtinModelEndpointsQueryAtom} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import settingsProvidersCatalog from "@agenta/i18n/catalogs/settings.providers"
import {firstReadFailed} from "@agenta/shared/utils"
import {Banner, EmptyBlock, ListGroup, ListGroupSkeleton, ListRow} from "@agenta/ui/composed"
import {PaneBody, PaneFooter, useIsPanePhone} from "@agenta/ui/pane"
import {Button} from "@agenta/ui/ui"
import {Cpu, Plus} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {harnessMetaFor} from "../../DrillInView/SchemaControls/harnessMeta"
import {credentialSummaryText} from "../providerCardText"
import {ProviderMark} from "../ProviderMark"
import {useMountedSubscriptions} from "../useMountedSubscriptions"

export interface ProviderListBodyProps {
    onAdd: () => void
    /** The host runs prompts, not agents. */
    promptsOnly?: boolean
    onOpenConnection: (connection: ProviderConnection) => void
    onOpenSubscription: (connection: ProviderConnection) => void
    onOpenBuiltin: () => void
    /** A login the deployment mounts, by the key of its pair. */
    onOpenMounted: (pairKey: string) => void
}

export const ProviderListBody = ({
    onAdd,
    promptsOnly = false,
    onOpenConnection,
    onOpenSubscription,
    onOpenBuiltin,
    onOpenMounted,
}: ProviderListBodyProps) => {
    const t = useT(providerListCatalog, settingsProvidersCatalog, commonCatalog)
    const phone = useIsPanePhone()
    const connections = useAtomValue(providerConnectionsAtom)
    const vault = useAtomValue(vaultSecretsQueryAtom)
    const builtinEndpoints = useAtomValue(builtinModelEndpointsQueryAtom).data
    const {pairs} = useMountedSubscriptions()
    const mounted = promptsOnly ? [] : pairs
    const organization = useAtomValue(organizationProviderConnectionsAtom)
    const agentsOnly = promptsOnly ? organization : []
    const list = useMemo(
        () => buildModelProviderList({connections, builtinEndpoints, promptsOnly}),
        [connections, builtinEndpoints, promptsOnly],
    )
    const readFailed = firstReadFailed(vault)
    const failed = readFailed && !connections.length
    const empty =
        !failed &&
        !list.builtin &&
        !list.subscriptions.length &&
        !list.apiKeys.length &&
        !mounted.length &&
        !agentsOnly.length
    const add = {
        label: t("entityUi.providerList.addProviderOrSubscription"),
        icon: <Plus aria-hidden />,
        onSelect: onAdd,
    }

    return (
        <PaneBody>
            {vault.isPending && !readFailed ? (
                <>
                    <ListGroupSkeleton label rows={1} />
                    <ListGroupSkeleton label rows={2} />
                    <ListGroupSkeleton label rows={2} lines={2} />
                </>
            ) : empty ? (
                <EmptyBlock
                    icon={<Cpu aria-hidden />}
                    title={t("entityUi.providerList.emptyTitle")}
                    description={t("entityUi.providerList.emptyDescription")}
                />
            ) : (
                <>
                    {failed ? (
                        <Banner
                            tone="destructive"
                            actions={[
                                {
                                    label: t("common.retry"),
                                    busy: vault.isFetching,
                                    onSelect: () => void vault.refetch(),
                                },
                            ]}
                        >
                            {t("entityUi.providerList.loadFailed")}
                        </Banner>
                    ) : null}
                    {list.builtin ? (
                        <div className="animate-in fade-in duration-[var(--duration-fast)] motion-reduce:animate-none">
                            <ListGroup label={{children: t("entityUi.providerList.builtIn")}}>
                                <ListRow
                                    mark={<ProviderMark kind="agenta" />}
                                    title={t("entityUi.providerList.agenta")}
                                    onOpen={onOpenBuiltin}
                                />
                            </ListGroup>
                        </div>
                    ) : null}
                    {list.subscriptions.length || mounted.length ? (
                        <ListGroup label={{children: t("entityUi.providerList.subscriptions")}}>
                            {list.subscriptions.map(({connection, signInNeeded}) => (
                                <ListRow
                                    key={connection.id}
                                    mark={<ProviderMark kind={connection.kind} />}
                                    title={connection.name}
                                    onOpen={() => onOpenSubscription(connection)}
                                    end={
                                        signInNeeded
                                            ? {
                                                  kind: "badge",
                                                  badge: {
                                                      kind: "status",
                                                      tone: "warning",
                                                      label: t("settings.providers.needsSignIn"),
                                                  },
                                              }
                                            : undefined
                                    }
                                />
                            ))}
                            {mounted.map((pair) => (
                                <ListRow
                                    key={pair.key}
                                    mark={<ProviderMark kind={pair.provider} />}
                                    title={pair.name}
                                    onOpen={() => onOpenMounted(pair.key)}
                                    end={{kind: "value", text: harnessMetaFor(pair.harness).label}}
                                />
                            ))}
                        </ListGroup>
                    ) : null}
                    {list.apiKeys.length ? (
                        <ListGroup label={{children: t("entityUi.providerList.apiKeys")}} lines={2}>
                            {list.apiKeys.map((connection) => (
                                <ListRow
                                    key={connection.id}
                                    mark={<ProviderMark kind={connection.kind} />}
                                    title={connection.name}
                                    meta={credentialSummaryText(connection) || undefined}
                                    onOpen={() => onOpenConnection(connection)}
                                />
                            ))}
                        </ListGroup>
                    ) : null}
                    {agentsOnly.length ? (
                        <ListGroup label={{children: t("entityUi.providerList.organization")}}>
                            {agentsOnly.map((connection) => (
                                <ListRow
                                    key={connection.id}
                                    mark={<ProviderMark kind={connection.kind} />}
                                    title={connection.name}
                                    disabledReason={t(
                                        "entityUi.providerList.organizationAgentsOnly",
                                    )}
                                    end={{
                                        kind: "value",
                                        text: t("entityUi.providerList.agentsOnly"),
                                    }}
                                />
                            ))}
                        </ListGroup>
                    ) : null}
                </>
            )}
            {phone ? (
                <PaneFooter>
                    <Button onClick={add.onSelect}>
                        {add.icon}
                        {add.label}
                    </Button>
                </PaneFooter>
            ) : null}
        </PaneBody>
    )
}
