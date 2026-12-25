/** Model providers: the views, the connection form, and the text of their rows. */
export {
    builtinModelsView,
    providerAddView,
    providerConnectionView,
    providerListView,
    type BuiltinModelsViewParams,
    type ProviderAddViewParams,
    type ProviderConnectionViewParams,
    type ProviderListViewParams,
} from "./views/providerViews"
export {
    mountedSubscriptionView,
    subscriptionSignInView,
    subscriptionTokenView,
    subscriptionViewFor,
    subscriptionViewOf,
    type SubscriptionViewParams,
} from "./views/subscriptionViews"
export {
    ProviderOwnerChoiceContext,
    ProviderOwnersContext,
    type ProviderOwnerScope,
} from "./views/providerOwners"
export type {ProviderRequest} from "./views/useProviderRequest"
export {
    SubscriptionSignInCard,
    type SubscriptionSignInCardProps,
    type SubscriptionSignInState,
} from "./views/SubscriptionSignInCard"
export {
    default as ProviderConnectionCard,
    type ProviderCardSaveState,
    type ProviderConnectionCardProps,
    type ProviderOwnerChoice,
} from "./ProviderConnectionCard"
export {default as ActiveModelsSection, type ActiveModelsSectionProps} from "./ActiveModelsSection"
export {
    default as HarnessesSection,
    type HarnessChoice,
    type HarnessesSectionProps,
} from "./HarnessesSection"
export {
    default as OrganizationProjectsSection,
    type OrganizationConnectionScope,
    type OrganizationProjectChoice,
    type OrganizationProjectOption,
    type OrganizationProjectsSectionProps,
} from "./OrganizationProjectsSection"
export {organizationRefusal, organizationSaveError} from "./useOrganizationProjectsDraft"

/** What the shared config panel's model picker needs from its host. */
export {useLLMProviderConfig, type LLMProviderConfig} from "./useLLMProviderConfig"

/** The automatic key check of the key forms: one probe at a time, with Stop. */
export {useKeyCheck, type KeyCheck, type KeyCheckRequest, type KeyCheckState} from "./useKeyCheck"

/** Saving one API key without a view, for inline add-key forms. */
export {
    KEY_PROVIDERS,
    keyPlaceholderFor,
    newProviderKeyDraft,
    useSaveProviderKey,
} from "./useSaveProviderKey"

/** Provider and subscription text in the active language, for the Settings rows. */
export {providerIconFor} from "./providerIcon"
export {credentialSummaryText} from "./providerCardText"
export {neverSignedIn, subscriptionStatusLine} from "./subscriptionText"
export {
    CLOUD_PLATFORMS,
    MODEL_PROVIDERS,
    providerCatalogDescription,
    providerCatalogTitle,
    SUBSCRIPTION_HINT,
    SUBSCRIPTION_PRODUCTS,
    type SubscriptionProduct,
} from "./providerCatalogText"
