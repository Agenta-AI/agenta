/**
 * What the Model, Permissions and Advanced sections read from an agent's configuration: the model
 * and its picker, the permission policy, and the sandbox. One hook, because the harness feeds all
 * three.
 */
import {useCallback, useEffect, useMemo} from "react"

import type {SchemaProperty} from "@agenta/entities/shared"
import {
    harnessCapabilitiesAtomFamily,
    harnessCatalogFailedAtom,
    retryHarnessCatalogAtom,
} from "@agenta/entities/workflow"
import {useAtomValue, useSetAtom} from "jotai"

import type {PickerSelection} from "../connectionPicker"
import {
    allowedConnectionModes,
    composeModelValue,
    connectionFromConfig,
    harnessSupportsUserMcp,
    modelIdFromConfig,
    bareConnectionModelId,
    modelLabel,
    providerForModel,
} from "../connectionUtils"
import {selectableHarnesses} from "../harnessMeta"
import {
    isPermissionPolicy,
    permissionPolicyLabel,
    permissionPolicyOptionsForEnum,
} from "../permissionPolicy"

import {useAdvancedParts} from "./advancedParts"
import {effectiveHarnessValue, enumLabel} from "./agentTemplateUtils"

export function useModelHarness({
    schema,
    config,
    onChange,
    disabled,
    revisionId,
    normalizeSandbox = false,
}: {
    schema?: SchemaProperty | null
    config: Record<string, unknown>
    onChange: (next: Record<string, unknown>) => void
    disabled?: boolean
    revisionId?: string | null
    /** Only the live panel owner normalizes; a view that reads the hook never does. */
    normalizeSandbox?: boolean
}) {
    const props = (schema?.properties ?? {}) as Record<string, SchemaProperty>
    const subProps = useCallback(
        (section: string): Record<string, SchemaProperty> =>
            (props[section]?.properties as Record<string, SchemaProperty>) ?? {},
        [props],
    )
    const harnessProps = subProps("harness")
    const runnerProps = subProps("runner")

    const asObject = useCallback(
        (key: string): Record<string, unknown> =>
            config[key] && typeof config[key] === "object" && !Array.isArray(config[key])
                ? (config[key] as Record<string, unknown>)
                : {},
        [config],
    )
    const harness = asObject("harness")
    const runner = asObject("runner")
    const advancedParts = useAdvancedParts(schema, config, revisionId ?? null)
    const {sandbox, sandboxKind, shownSandboxKind, sandboxOptions} = advancedParts.sandbox

    const runnerPermissions =
        runner.permissions && typeof runner.permissions === "object"
            ? (runner.permissions as Record<string, unknown>)
            : {}
    const runnerPermissionValue = isPermissionPolicy(runnerPermissions.default)
        ? runnerPermissions.default
        : null
    const runnerPermissionSchema = (
        runnerProps.permissions?.properties as Record<string, SchemaProperty> | undefined
    )?.default

    // Replace one nested execution section (harness / runner / sandbox), leaving the rest intact.
    const setSection = useCallback(
        (key: string, sectionValue: unknown) => onChange({...config, [key]: sectionValue}),
        [config, onChange],
    )
    useEffect(() => {
        if (disabled || !normalizeSandbox) return
        if (sandboxOptions.some((option) => option.value === shownSandboxKind)) return
        const availableValue = sandboxOptions[0]?.value ?? null
        if (availableValue && availableValue !== sandboxKind) {
            setSection("sandbox", {...sandbox, kind: availableValue})
        }
    }, [
        disabled,
        normalizeSandbox,
        sandbox,
        sandboxOptions,
        sandboxKind,
        shownSandboxKind,
        setSection,
    ])

    // Model + credential connection (`llm`). It is ALWAYS a structured object (the harness-filtered
    // picker only ever produces one); a legacy bare string is read for display. composeModelValue
    // carries through extra keys (e.g. `extras`) so a form edit never silently drops them. The picker
    // is harness-filtered: selecting a model sets BOTH the model id and its provider, fed by the
    // `/inspect` capability map below.
    const harnessValue = effectiveHarnessValue(harness)
    const llm = config.llm
    const modelId = useMemo(() => modelIdFromConfig(llm), [llm])
    const connection = useMemo(() => connectionFromConfig(llm), [llm])

    // Harness capability map, resolved from the schema's declared `x-ag-harness-ref` on the harness
    // `kind` field (its target is the `harnesses` catalog). The ref is what opts this field into
    // catalog-driven capabilities: we only apply the map when the schema declares it, otherwise the
    // connectionUtils helpers fall back to a permissive, unfiltered picker. The catalog itself is
    // global, so the ref string also keys the atom.
    const harnessRef = (harnessProps.kind as Record<string, unknown> | undefined)?.[
        "x-ag-harness-ref"
    ]
    const harnessRefKey = typeof harnessRef === "string" && harnessRef ? harnessRef : null
    const capabilitiesFromCatalog = useAtomValue(
        useMemo(() => harnessCapabilitiesAtomFamily(harnessRefKey ?? ""), [harnessRefKey]),
    )
    const capabilities = harnessRefKey ? capabilitiesFromCatalog : null
    const catalogFailed = useAtomValue(harnessCatalogFailedAtom)
    const retryCatalog = useSetAtom(retryHarnessCatalogAtom)
    // The schema asked for the catalog and it did not load: the picker says so.
    const catalogFailedFor = Boolean(harnessRefKey) && !capabilities && catalogFailed
    const mcpSupported = harnessSupportsUserMcp(capabilities, harnessValue)

    const modeOptions = useMemo(
        () => allowedConnectionModes(capabilities, harnessValue),
        [capabilities, harnessValue],
    )

    // A picked connection row carries its model, provider family, connection and harness. All four
    // land in ONE `onChange`: writing `llm` and `harness` through two calls would have the second
    // overwrite the first, since both compose from the same (stale) `config`.
    //
    // The provider comes from the PICK alone — never from the config being replaced. A row whose
    // family cannot be resolved writes none: keeping the previous model's family would persist a
    // connection contradicting it (a Bedrock pick under Claude Code carrying a leftover
    // "openrouter"), which the server rejects on the resolved (provider, deployment) pair.
    const applyPickerSelection = useCallback(
        (selection: PickerSelection) => {
            const nextHarness = selection.harness ?? harnessValue
            const nextLlm = composeModelValue({
                modelId: selection.modelId,
                provider:
                    selection.provider ??
                    providerForModel(capabilities, nextHarness, selection.modelId),
                mode: selection.mode,
                slug: selection.slug,
                namespace: selection.namespace,
                existing: llm,
            })
            onChange({
                ...config,
                llm: nextLlm,
                ...(nextHarness && nextHarness !== harnessValue
                    ? {harness: {...harness, kind: nextHarness}}
                    : {}),
            })
        },
        [capabilities, config, connection.provider, harness, harnessValue, llm, onChange],
    )

    // Model is deliberately NOT cleared on a harness switch that can't reach it: the compatibility
    // panel flags it instead, so the user's choice survives (Arda's call; may error at run time).

    // Reset a connection mode that the new harness does not allow; a harness with no list allows all.
    useEffect(() => {
        if (disabled || modeOptions.length === 0 || modeOptions.includes(connection.mode)) return
        onChange({
            ...config,
            llm: composeModelValue({
                modelId,
                provider: connection.provider,
                mode: modeOptions[0],
                slug: null,
                namespace: null,
                scope: null,
                existing: llm,
            }),
        })
    }, [disabled, config, connection, llm, modeOptions, modelId, onChange])

    // Prefer the harness catalog's label ("Sonnet") over the stored id ("sonnet"), so the summary
    // names the model the way the picker did. A connection model key is namespaced
    // ("<connection>/<deployment>/..."), which neither the catalog nor the schema knows it by, so
    // both are also asked about its bare id — the summary must read as a model name either way.
    const bareModel = modelId ? bareConnectionModelId(modelId) : null
    const harnessName = enumLabel(harnessProps.kind, harness.kind)
    const modelName =
        modelLabel(capabilities, harnessValue, modelId) ??
        modelLabel(capabilities, harnessValue, bareModel) ??
        enumLabel(props.llm, bareModel)
    const modelSummary = [harnessName, modelName].filter(Boolean).join(" · ") || undefined

    // Shared with the composer's `/permissions` palette, so the two lists cannot drift.
    const policyOptions = useMemo(
        () =>
            permissionPolicyOptionsForEnum(runnerPermissionSchema?.enum).map((option) => ({
                value: option.value,
                title: option.label,
                help: option.help,
            })),
        [runnerPermissionSchema],
    )
    const policyValue = runnerPermissionValue ?? "allow_reads"

    const schemaHarnesses = Array.isArray(harnessProps.kind?.enum)
        ? (harnessProps.kind.enum as unknown[]).map(String)
        : []
    const harnessList = useMemo(
        () => selectableHarnesses(capabilities ? Object.keys(capabilities) : schemaHarnesses),

        [capabilities, schemaHarnesses.join(",")],
    )

    return {
        hasModelOrHarness: Boolean(props.llm || harnessProps.kind),
        mcpSupported,
        /** "Claude Sonnet 4.5"; undefined with no model set. */
        modelName: modelName || undefined,
        /** "Claude Code · Claude Sonnet 4.5". */
        modelSummary,
        picker: {
            capabilities,
            harnessIds: harnessList,
            harness: harnessValue,
            modelId,
            provider: connection.provider ?? null,
            mode: connection.mode,
            slug: connection.slug ?? null,
            namespace: connection.namespace,
            onSelect: applyPickerSelection,
        },
        /** Set when the harness catalog did not load. */
        retryCatalog: catalogFailedFor ? retryCatalog : null,
        policy: runnerPermissionSchema
            ? {
                  value: policyValue,
                  label: permissionPolicyLabel(policyValue) ?? policyValue,
                  options: policyOptions,
                  onChange: (value: string) =>
                      setSection("runner", {
                          ...runner,
                          permissions: {...runnerPermissions, default: value},
                      }),
              }
            : null,
        hasAdvanced: advancedParts.parts.length > 0,
        /** The sandbox's name, while this container may show it. */
        sandboxLabel: advancedParts.sandboxShown ? advancedParts.sandbox.label : undefined,
    }
}
