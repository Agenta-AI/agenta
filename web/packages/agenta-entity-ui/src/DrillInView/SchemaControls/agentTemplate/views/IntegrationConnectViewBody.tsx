import {toolIntegrationDetailQueryFamily} from "@agenta/entities/gatewayTool"
import {useT} from "@agenta/i18n"
import connectFormCatalog from "@agenta/i18n/catalogs/entityUi.connectForm"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import {ErrorBlock, FieldSkeleton, IconTile, ItemHero} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {SkeletonBlock} from "@agenta/ui/ui"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import {ConnectFormFields, useConnectForm} from "../../../../gatewayTool/components/ConnectForm"
import {ProviderLogo} from "../../sectionGroups"

import type {IntegrationConnectViewParams} from "./integrationConnectView"

const IntegrationConnectViewBody = ({params}: ViewProps<IntegrationConnectViewParams>) => {
    const t = useT(integrationViewsCatalog)
    const query = useAtomValue(toolIntegrationDetailQueryFamily(params.integrationKey))
    const integration = query.data?.integration ?? null
    useViewTitle(integration?.name ?? params.integrationKey)
    return (
        <PaneBody>
            {integration ? (
                <ConnectForm
                    params={params}
                    name={integration.name}
                    logo={integration.logo ?? null}
                    authSchemes={integration.auth_schemes ?? []}
                />
            ) : query.isError ? (
                <ErrorBlock
                    title={t("entityUi.integrationViews.appLoadError")}
                    onRetry={() => void query.refetch()}
                    retrying={query.isFetching}
                />
            ) : (
                // The form starts from the app's sign-in methods, so it waits for them.
                <ConnectFormSkeleton askOwner={(params.owners?.length ?? 0) > 1} />
            )}
        </PaneBody>
    )
}

/** The connect form's outline while the app loads: the same blocks at the same heights. */
const ConnectFormSkeleton = ({askOwner}: {askOwner: boolean}) => {
    const t = useT(connectFormCatalog)
    // The footer keeps its Connect label, disabled, so it does not change when the form lands.
    useViewForm({
        dirty: false,
        blocked: null,
        saveLabel: t("entityUi.connectForm.connect"),
        save: async () => false,
    })
    return (
        <>
            <div aria-hidden className="flex items-center gap-3">
                <SkeletonBlock shape="mark" className="size-10" />
                <SkeletonBlock className="h-3.5 w-32" />
            </div>
            <FieldSkeleton />
            {askOwner ? <FieldSkeleton control="scope" /> : null}
        </>
    )
}

const ConnectForm = ({
    params,
    name,
    logo,
    authSchemes,
}: {
    params: IntegrationConnectViewParams
    name: string
    logo: string | null
    authSchemes: string[]
}) => {
    const t = useT(integrationViewsCatalog, connectFormCatalog)
    const form = useConnectForm({
        integrationKey: params.integrationKey,
        integrationName: name,
        authSchemes,
        owners: params.owners,
        onCreated: params.onCreated,
    })
    useViewForm({
        // The name is filled in from the start, so Connect works at once. Leaving asks only after
        // the person changed a field.
        dirty: form.dirty,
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
        </>
    )
}

export default IntegrationConnectViewBody
