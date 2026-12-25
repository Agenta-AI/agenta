/**
 * A subscription login the deployment mounts, in one harness. Nothing is stored for it but which of
 * the plan's models the model picker offers; a click applies at once.
 */
import {useMemo} from "react"

import {
    subscriptionPairModelRows,
    subscriptionPairModels,
    subscriptionPairModelsAtom,
} from "@agenta/entities/secret"
import {harnessCapabilitiesAtomFamily} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import providerDrawerCatalog from "@agenta/i18n/catalogs/entityUi.providerDrawer"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import subscriptionSignInCatalog from "@agenta/i18n/catalogs/entityUi.subscriptionSignIn"
import {EmptyRow, ItemHero, ListGroup, ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody, PaneLoadView} from "@agenta/ui/pane"
import {Badge} from "@agenta/ui/ui"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {Cube} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import {RemovedItemState} from "../../DrillInView/SchemaControls/agentTemplate/views/RemovedItemState"
import {harnessMetaFor} from "../../DrillInView/SchemaControls/harnessMeta"
import {ModelRows} from "../ModelRows"
import {ProviderMark} from "../ProviderMark"
import {useMountedSubscriptions} from "../useMountedSubscriptions"

import type {MountedSubscriptionViewParams} from "./subscriptionViews"

/** The capability map is global; the key only records which surface asked for it. */
const HARNESS_CATALOG_KEY = "agenta:model-providers:subscriptions"

const MountedSubscriptionViewBody = ({params, nav}: ViewProps<MountedSubscriptionViewParams>) => {
    const t = useT(providerDrawerCatalog, providerListCatalog, subscriptionSignInCatalog)
    const {pairs, pending} = useMountedSubscriptions()
    const pair = pairs.find((candidate) => candidate.key === params.pairKey)
    useViewTitle(pair?.name ?? null)
    const capabilities = useAtomValue(harnessCapabilitiesAtomFamily(HARNESS_CATALOG_KEY))
    const saved = useAtomValue(subscriptionPairModelsAtom)[params.pairKey]
    const save = useSetAtom(subscriptionPairModelsAtom)
    const {models, defaults} = useMemo(
        () => (pair ? subscriptionPairModels(capabilities, pair) : {models: [], defaults: []}),
        [capabilities, pair],
    )
    if (!pair && pending)
        return (
            <PaneBody>
                <PaneLoadView
                    load={{kind: "loading"}}
                    label={t("entityUi.providerList.connectionLoading")}
                    skeleton={<ListGroupSkeleton label rows={3} />}
                >
                    {() => null}
                </PaneLoadView>
            </PaneBody>
        )
    if (!pair)
        return (
            <RemovedItemState
                icon={<Cube aria-hidden />}
                message={t("entityUi.providerList.connectionRemoved")}
                onBack={() => void nav.back()}
            />
        )

    // Untouched, a pair offers the plan's recommended models, else all of them. A saved empty
    // list is a choice.
    const checked = saved ?? (defaults.length ? defaults : models)
    const rows = subscriptionPairModelRows({models, defaults, saved})
    return (
        <PaneBody>
            <ItemHero
                mark={<ProviderMark kind={pair.provider} size={40} />}
                title={pair.name}
                status={
                    <Badge variant="success">
                        {t("entityUi.subscriptionSignIn.connectedStatus")}
                    </Badge>
                }
                meta={t("entityUi.providerDrawer.mountedIn", {
                    harness: harnessMetaFor(pair.harness).label,
                })}
            />
            <ListGroup
                label={{
                    children: t("entityUi.providerDrawer.pickerModels"),
                    help: t("entityUi.providerDrawer.planDefinesList"),
                }}
                capped={rows.length > 0}
            >
                {rows.length ? (
                    <ModelRows
                        options={rows.map((id) => ({
                            id,
                            checked: checked.includes(id),
                            isDefault: defaults.includes(id),
                            unavailable: !models.includes(id),
                        }))}
                        onToggle={(id, next) =>
                            save({
                                pairKey: pair.key,
                                models: next
                                    ? [...checked.filter((model) => model !== id), id]
                                    : checked.filter((model) => model !== id),
                            })
                        }
                    />
                ) : (
                    <EmptyRow icon={<Cube aria-hidden />}>
                        {t("entityUi.providerDrawer.noModelsForPlan", {name: pair.name})}
                    </EmptyRow>
                )}
            </ListGroup>
        </PaneBody>
    )
}

export default MountedSubscriptionViewBody
