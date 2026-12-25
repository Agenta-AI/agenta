/** The provider views while their code loads: the title, the shape of the view, its real footer. */
import {providerTitleForKind, subscriptionProviderName} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import providerDrawerCatalog from "@agenta/i18n/catalogs/entityUi.providerDrawer"
import providerKeyFormCatalog from "@agenta/i18n/catalogs/entityUi.providerKeyForm"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import subscriptionSignInCatalog from "@agenta/i18n/catalogs/entityUi.subscriptionSignIn"
import settingsProvidersCatalog from "@agenta/i18n/catalogs/settings.providers"
import {FieldSkeleton, ItemHeroSkeleton, ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {SkeletonBlock} from "@agenta/ui/ui"
import {useViewForm, useViewTitle} from "@agenta/ui/view-stack"

import {providerDisplayTitle} from "../providerFieldText"

import type {ProviderConnectionViewParams} from "./providerViews"
import type {SubscriptionViewParams} from "./subscriptionViews"

/** The footer before there is a form: Save is off, or there is none. */
export const PendingForm = ({saveLabel, actionRow}: {saveLabel?: string; actionRow?: false}) => {
    useViewForm({dirty: false, blocked: null, save: async () => "stay", saveLabel, actionRow})
    return null
}

/** Name and the key; a saved connection has its models too. */
export const ConnectionFormSkeleton = ({saved}: {saved: boolean}) => {
    const t = useT(providerKeyFormCatalog)
    return (
        <>
            <FieldSkeleton label={t("entityUi.providerKeyForm.name")} />
            <FieldSkeleton />
            {saved ? <ListGroupSkeleton label rows={3} /> : null}
        </>
    )
}

export const ProviderConnectionLoading = ({kind, connectionId}: ProviderConnectionViewParams) => {
    const t = useT(providerListCatalog)
    useViewTitle(providerDisplayTitle(kind, providerTitleForKind(kind)))
    return (
        <PaneBody>
            <PendingForm saveLabel={t("entityUi.providerList.saveConnection")} />
            <ConnectionFormSkeleton saved={Boolean(connectionId)} />
        </PaneBody>
    )
}

export const ProviderListSkeleton = () => (
    <>
        <ListGroupSkeleton label rows={1} />
        <ListGroupSkeleton label rows={2} />
        <ListGroupSkeleton label rows={2} lines={2} />
    </>
)

export const ProviderListLoading = () => {
    const t = useT(providerDrawerCatalog)
    useViewTitle(t("entityUi.providerDrawer.modelProviders"))
    return (
        <PaneBody>
            <ProviderListSkeleton />
        </PaneBody>
    )
}

export const BuiltinModelsLoading = () => {
    const t = useT(providerListCatalog, settingsProvidersCatalog)
    useViewTitle(t("entityUi.providerList.agenta"))
    return (
        <PaneBody>
            <FieldSkeleton label={t("settings.providers.apiKey")} />
            <ListGroupSkeleton label rows={3} />
        </PaneBody>
    )
}

export const SubscriptionSignInLoading = ({provider}: SubscriptionViewParams) => {
    useViewTitle(subscriptionProviderName(provider))
    return (
        <PaneBody>
            <ItemHeroSkeleton />
            <SkeletonBlock shape="soft" className="h-control-sm w-32" />
        </PaneBody>
    )
}

export const SubscriptionTokenLoading = ({provider}: SubscriptionViewParams) => {
    const t = useT(subscriptionSignInCatalog)
    useViewTitle(subscriptionProviderName(provider))
    return (
        <PaneBody>
            <PendingForm saveLabel={t("entityUi.subscriptionSignIn.connect")} />
            <ItemHeroSkeleton />
            <FieldSkeleton />
            <FieldSkeleton />
        </PaneBody>
    )
}

export const MountedSubscriptionLoading = () => (
    <PaneBody>
        <ItemHeroSkeleton />
        <ListGroupSkeleton label rows={3} />
    </PaneBody>
)
