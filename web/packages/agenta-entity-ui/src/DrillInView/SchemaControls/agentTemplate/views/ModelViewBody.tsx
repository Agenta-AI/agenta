import {
    agentRequirementsAtomFamily,
    isPersonalRequirement,
    modelRequirement,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import agentTemplateCatalog from "@agenta/i18n/catalogs/entityUi.agentTemplate"
import settingsProvidersCatalog from "@agenta/i18n/catalogs/settings.providers"
import {PaneBody, PaneFooter} from "@agenta/ui/pane"
import {
    ManageProvidersButton,
    ModelPickerList,
    type ProviderGroup,
} from "@agenta/ui/select-llm-provider"
import {useViewTitle, type ViewDef, type ViewProps} from "@agenta/ui/view-stack"
import deepEqual from "fast-deep-equal"
import {useAtomValue, useStore} from "jotai"

import {MODEL_PROVIDERS, providerCatalogTitle} from "../../../../secretProvider/providerCatalogText"
import {
    providerConnectionView,
    providerListView,
} from "../../../../secretProvider/views/providerViews"
import {subscriptionViewOf} from "../../../../secretProvider/views/subscriptionViews"
import {pickerSelectionFrom} from "../../connectionPicker"
import {needsSetupReasonText} from "../needsSetupText"
import {rememberModelPick} from "../rememberModelPick"
import {useAgentConfigWriter} from "../useAgentConfigWriter"
import {useModelHarness} from "../useModelHarness"
import {useModelPicker} from "../useModelPicker"

import type {ModelViewParams} from "./modelView"

const ModelViewBody = ({target, nav}: ViewProps<ModelViewParams>) => {
    const t = useT(agentTemplateCatalog, commonCatalog, settingsProvidersCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const store = useStore()
    // A personal requirement is each runner's own, not the agent's.
    const requirements = useAtomValue(agentRequirementsAtomFamily(writer.revisionId))
    const requirement = modelRequirement(
        requirements?.filter((r) => !isPersonalRequirement(r)) ?? [],
    )
    const {picker, catalogFailure} = useModelHarness({
        schema: writer.schema,
        config: writer.agent,
        onChange: (next) => {
            if (!writer.update(() => next)) return
            // The next new agent starts with this model.
            if (
                !deepEqual(next.llm, writer.agent.llm) ||
                !deepEqual(next.harness, writer.agent.harness)
            )
                rememberModelPick(store, next)
        },
        disabled: writer.readOnly,
        revisionId: writer.revisionId,
    })
    const {groups, connections, picked, status, retry, retrying, beforeProviderView} =
        useModelPicker({
            picker,
            catalogFailure,
            replaceable: writer.revisionId.startsWith("local-"),
            onlyCurrentConnection: requirement?.kind === "model",
        })
    useViewTitle(t("entityUi.agentTemplate.model"))

    const openProvider = <P,>(view: ViewDef<P>, params: P) => {
        beforeProviderView()
        void nav.push?.(view, params, {kind: "project"})
    }
    const withSignIn = (group: ProviderGroup): ProviderGroup => {
        const connection = group.disabled
            ? connections.find((candidate) => candidate.id === group.key)
            : undefined
        if (!connection || writer.readOnly) return group
        const {view, params} = subscriptionViewOf(connection)
        return {
            ...group,
            action: {
                label: t("common.signIn"),
                onSelect: () => openProvider(view, params),
            },
        }
    }
    // No model to pick: one head per provider, to connect it from here.
    const providers = (): ProviderGroup[] =>
        MODEL_PROVIDERS.map((entry) => ({
            key: entry.kind,
            label: providerCatalogTitle(entry, t),
            options: [],
            action: writer.readOnly
                ? undefined
                : {
                      label: t("common.connect"),
                      onSelect: () => openProvider(providerConnectionView, {kind: entry.kind}),
                  },
        }))
    const reason = needsSetupReasonText(requirement?.reason)
    return (
        <PaneBody mode="fill">
            <ModelPickerList
                state={
                    status === "loading" || retrying
                        ? {kind: "loading"}
                        : status === "error"
                          ? {kind: "error", onRetry: retry}
                          : {
                                kind: "ready",
                                groups: [
                                    ...groups.map(withSignIn),
                                    ...(groups.every((group) => group.options.length === 0)
                                        ? providers()
                                        : []),
                                ],
                            }
                }
                value={picked.modelId ?? undefined}
                selectedKey={picked.key}
                onChange={(value, option) =>
                    picker.onSelect(pickerSelectionFrom(value, option.metadata))
                }
                disabled={writer.readOnly}
                notice={reason ?? undefined}
            />
            <PaneFooter
                row={<ManageProvidersButton onClick={() => openProvider(providerListView, {})} />}
            />
        </PaneBody>
    )
}

export default ModelViewBody
