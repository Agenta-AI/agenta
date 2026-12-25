import {useCallback, useMemo, useRef} from "react"

import {
    buildConnectionModelGroups,
    providerConnectionsAtom,
    vaultSecretsQueryAtom,
} from "@agenta/entities/secret"
import {harnessCapabilitiesAtomFamily} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import providerDrawerCatalog from "@agenta/i18n/catalogs/entityUi.providerDrawer"
import {ManageProvidersRow, type ProviderGroup} from "@agenta/ui/select-llm-provider"
import {useViewOpener} from "@agenta/ui/view-stack"
import {Plus} from "@phosphor-icons/react"
import {atom, useAtomValue} from "jotai"

import {providerListView} from "./views/providerViews"

/** Names which surface drove the (global, project-independent) harness catalog lookup. */
const HARNESS_CATALOG_KEY = "agenta:playground:model-picker"

/** Only claim "nothing connected" once the vault has answered; before that it is just unknown. */
const vaultLoadedAtom = atom((get) => Array.isArray(get(vaultSecretsQueryAtom).data))

/** The empty-state button; its own component so its text follows the language. */
const SetUpProvidersButton = ({onClick}: {onClick: () => void}) => {
    const t = useT(providerDrawerCatalog)
    return (
        <button
            type="button"
            onClick={onClick}
            className="flex w-full cursor-pointer items-center gap-2 rounded-control-sm border border-dashed border-border bg-transparent px-3 py-1.5 text-left text-field-md text-muted-foreground hover:border-primary hover:text-foreground"
        >
            <Plus size={14} className="shrink-0" />
            {t("entityUi.providerDrawer.setUpProviders")}
        </button>
    )
}

/**
 * What the shared config panel's model picker needs from its host:
 * - connectionGroupsFor: stored connections as groups, given the caller's static catalog
 * - extraOptionGroups: the same groups with no catalog, for a caller that has none. A caller that
 *   cannot persist a slug filters it through `withoutSlugBoundGroups`.
 * - footerContent and emptyStateContent: open Model providers for prompts
 * - overlay: the dialog that shows Model providers on a page with no pane
 */
export function useLLMProviderConfig() {
    const connections = useAtomValue(providerConnectionsAtom)
    // The curated model names ("GPT-5.6 Luna"). Null until it resolves, which leaves the rows on
    // their model ids.
    const capabilities = useAtomValue(harnessCapabilitiesAtomFamily(HARNESS_CATALOG_KEY))
    const vaultLoaded = useAtomValue(vaultLoadedAtom)
    const opener = useViewOpener()

    // One group per stored connection, with its slug in each option so a pick can persist which
    // credential it runs on. A connection with no saved model list needs the caller's catalog.
    const connectionGroupsFor = useCallback(
        (catalog?: Record<string, string[]>): ProviderGroup[] =>
            buildConnectionModelGroups({connections, catalog, capabilities}) as ProviderGroup[],
        [connections, capabilities],
    )

    const latestOpen = useRef(opener.open)
    latestOpen.current = opener.open
    // One identity: it fans out through DrillInUIContext to every config-panel consumer.
    const llmProviderConfig = useMemo(() => {
        const openProviders = () =>
            void latestOpen.current(providerListView, {runs: "prompts"}, {kind: "project"})
        return {
            connectionGroupsFor,
            extraOptionGroups: connectionGroupsFor(),
            footerContent: <ManageProvidersRow onClick={openProviders} />,
            emptyStateContent: vaultLoaded ? (
                <SetUpProvidersButton onClick={openProviders} />
            ) : null,
        }
    }, [connectionGroupsFor, vaultLoaded])

    return useMemo(
        () => ({llmProviderConfig, overlay: opener.dialog}),
        [llmProviderConfig, opener.dialog],
    )
}

export type LLMProviderConfig = ReturnType<typeof useLLMProviderConfig>["llmProviderConfig"]
