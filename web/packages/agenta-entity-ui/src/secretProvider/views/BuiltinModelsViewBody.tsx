/** Agenta's own models: the key is Agenta's, so everything here is read only. */
import {useMemo} from "react"

import {builtinModelsOf} from "@agenta/entities/secret"
import {
    agentModelCandidatesAtomFamily,
    builtinModelEndpointsQueryAtom,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import providerConnectionCatalog from "@agenta/i18n/catalogs/entityUi.providerConnection"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import settingsProvidersCatalog from "@agenta/i18n/catalogs/settings.providers"
import {EmptyRow, InputAffix, ListGroup} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {Field} from "@agenta/ui/ui"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {Cpu, LockSimple} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {modelDisplayName} from "../../DrillInView/SchemaControls/connectionUtils"
import {harnessMetaFor, selectableHarnesses} from "../../DrillInView/SchemaControls/harnessMeta"
import HarnessesSection from "../HarnessesSection"
import {ModelRows} from "../ModelRows"

import type {BuiltinModelsViewParams} from "./providerViews"
import {useProviderRequest} from "./useProviderRequest"

const nothing = () => undefined

const BuiltinModelsViewBody = ({params}: ViewProps<BuiltinModelsViewParams>) => {
    const t = useT(providerListCatalog, providerConnectionCatalog, settingsProvidersCatalog)
    useViewTitle(t("entityUi.providerList.agenta"))
    useProviderRequest(params.request)
    const models = builtinModelsOf(useAtomValue(builtinModelEndpointsQueryAtom).data)
    const {candidates, capabilities} = useAtomValue(agentModelCandidatesAtomFamily(false))
    const locked = t("entityUi.providerList.providedByAgenta")
    // The harnesses that run the built-in models, in the order the candidates offer them.
    const running = useMemo(
        () => [
            ...new Set(
                candidates
                    .filter((candidate) => candidate.namespace === "builtin")
                    .map((candidate) => candidate.harness),
            ),
        ],
        [candidates],
    )
    const harnesses = selectableHarnesses(Object.keys(capabilities ?? {}))

    return (
        <PaneBody>
            <Field label={t("settings.providers.apiKey")}>
                <InputAffix disabled value={locked} prefix={<LockSimple aria-hidden />} />
            </Field>
            <ListGroup
                label={{
                    children: t("entityUi.providerConnection.activeModels"),
                    tone: "field",
                }}
                capped={models.length > 0}
            >
                {models.length ? (
                    <ModelRows
                        namesOnly
                        options={models.map((id) => ({
                            id,
                            name: modelDisplayName(capabilities, running[0], id),
                            checked: true,
                            isDefault: false,
                            unavailable: false,
                        }))}
                        onToggle={nothing}
                        lockedReason={locked}
                    />
                ) : (
                    <EmptyRow icon={<Cpu aria-hidden />}>
                        {t("entityUi.providerList.noBuiltinModels")}
                    </EmptyRow>
                )}
            </ListGroup>
            {harnesses.length ? (
                <HarnessesSection
                    choices={harnesses.map((id) => ({
                        id,
                        label: harnessMetaFor(id).label,
                        supported: true,
                    }))}
                    selected={running}
                    onToggle={nothing}
                    lockedReason={locked}
                />
            ) : null}
        </PaneBody>
    )
}

export default BuiltinModelsViewBody
