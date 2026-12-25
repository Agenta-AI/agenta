import {toolIntegrationDetailQueryFamily} from "@agenta/entities/gatewayTool"
import {useT} from "@agenta/i18n"
import connectFormCatalog from "@agenta/i18n/catalogs/entityUi.connectForm"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import {firstReadFailed} from "@agenta/shared/utils"
import {humanizeActionKey} from "@agenta/shared/utils"
import {ErrorBlock, IconTile, ItemHero} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {useViewForm, useViewTitle, ViewFooterStart, type ViewProps} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import {ConnectFormFields, useConnectForm} from "../../../../gatewayTool/components/ConnectForm"
import {ProviderLogo} from "../../sectionGroups"

import {ConnectFormSkeleton} from "./ConnectFormSkeleton"
import type {IntegrationConnectViewParams} from "./integrationConnectView"

const IntegrationConnectViewBody = ({params, nav}: ViewProps<IntegrationConnectViewParams>) => {
    const t = useT(integrationViewsCatalog)
    const query = useAtomValue(toolIntegrationDetailQueryFamily(params.integrationKey))
    const integration = query.data?.integration ?? null
    // The slug is no name: the crumb waits, and a failed read writes the slug as words.
    useViewTitle(
        integration?.name ?? (query.isError ? humanizeActionKey(params.integrationKey) : null),
    )
    return (
        <PaneBody>
            {integration ? (
                <ConnectForm
                    params={params}
                    name={integration.name}
                    logo={integration.logo ?? null}
                    authSchemes={integration.auth_schemes ?? []}
                    onConnected={nav.cancel}
                />
            ) : query.isError || firstReadFailed(query) ? (
                <>
                    <NoForm footer={false} />
                    <ErrorBlock
                        title={t("entityUi.integrationViews.appLoadError")}
                        onRetry={() => void query.refetch()}
                        retrying={query.isFetching}
                    />
                </>
            ) : (
                // The form starts from the app's sign-in methods, so it waits for them.
                <>
                    <NoForm footer />
                    <ConnectFormSkeleton askOwner={(params.owners?.length ?? 0) > 1} />
                </>
            )}
        </PaneBody>
    )
}

/** The view before its form: Connect shows and is off, or no action row at all. */
const NoForm = ({footer}: {footer: boolean}) => {
    const t = useT(connectFormCatalog)
    useViewForm({
        dirty: false,
        blocked: null,
        saveLabel: t("entityUi.connectForm.connect"),
        ...(footer ? {} : {actionRow: false as const}),
        save: async () => false,
    })
    return null
}

const ConnectForm = ({
    params,
    name,
    logo,
    authSchemes,
    onConnected,
}: {
    params: IntegrationConnectViewParams
    name: string
    logo: string | null
    authSchemes: string[]
    /** The provider's window is done, so no Save press is there to leave the view. */
    onConnected: () => void
}) => {
    const t = useT(integrationViewsCatalog, connectFormCatalog)
    const form = useConnectForm({
        integrationKey: params.integrationKey,
        integrationName: name,
        authSchemes,
        owners: params.owners,
        onCreated: params.onCreated,
        onSignedIn: onConnected,
    })
    useViewForm({
        // The name is filled in, so Connect works at once; leaving asks only after a change.
        // While the provider's window is open the connection exists, so leaving loses nothing.
        dirty: form.dirty && !form.signingIn,
        busy: form.signingIn || undefined,
        saveWhenClean: true,
        blocked: form.nameMissing ? t("entityUi.connectForm.required") : null,
        leaveDescription: t("entityUi.integrationViews.connectLeaveDescription"),
        saveLabel: t("entityUi.connectForm.connect"),
        saveErrorText: t("entityUi.connectForm.submitFailed"),
        save: form.submit,
    })
    return (
        <>
            <ItemHero
                mark={
                    <IconTile size={40}>
                        <ProviderLogo logo={logo} size={20} />
                    </IconTile>
                }
                title={t("entityUi.connectForm.connectName", {name})}
            />
            <ConnectFormFields form={form} />
            {form.signingIn ? (
                <ViewFooterStart>
                    <span role="status" className="text-meta text-muted-foreground">
                        {t("entityUi.connectForm.finishInPopup")}
                    </span>
                </ViewFooterStart>
            ) : null}
        </>
    )
}

export default IntegrationConnectViewBody
