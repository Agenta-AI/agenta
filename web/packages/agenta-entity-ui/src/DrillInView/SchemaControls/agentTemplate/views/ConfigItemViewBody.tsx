import {useState, type ReactElement} from "react"

import {stableStringify} from "@agenta/entities/workflow/commitDiff"
import {useT, type CatalogKey} from "@agenta/i18n"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import toolFormCatalog from "@agenta/i18n/catalogs/entityUi.toolForm"
import {AutosizeTextarea, IconTile, ItemHero, ListGroup, ListRow} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {Field, Input, Switch} from "@agenta/ui/ui"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {WrenchIcon} from "@phosphor-icons/react"

import {toolItemIndex, toolItemRef} from "../configItemRef"
import {asObj, describeTool} from "../itemDescriptors"
import {PermissionPolicySelect} from "../PermissionPolicySelect"
import {isFieldMissing, toolFields, withToolField, type ToolField} from "../toolFields"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import type {ConfigItemViewParams} from "./configItemView"
import {ReadOnlyAgentBanner} from "./ReadOnlyAgentBanner"
import {RemovedItemState} from "./RemovedItemState"

const LABEL: Record<string, CatalogKey<typeof toolFormCatalog> | undefined> = {
    name: "entityUi.toolForm.name",
    description: "entityUi.toolForm.descriptionLabel",
    permission: "entityUi.toolForm.permission",
    additionalProperties: "entityUi.toolForm.allowExtraProperties",
    parameters: "entityUi.toolForm.parameters",
}

/** `search_context_size` as "Search context size". */
const readable = (name: string) => {
    const words = name.split(/[_\s-]+/).join(" ")
    return words.charAt(0).toUpperCase() + words.slice(1)
}

type Tool = Record<string, unknown>
/** The changed settings, by path: a change made elsewhere to another setting stays. */
type ToolEdits = Record<string, {path: ToolField["path"]; value: unknown}>

const withEdits = (tool: Tool, edits: ToolEdits): Tool =>
    Object.values(edits).reduce((next, {path, value}) => withToolField(next, path, value), tool)

const toolsOf = (agent: Record<string, unknown>): unknown[] =>
    Array.isArray(agent.tools) ? agent.tools : []

const ConfigItemViewBody = ({params, target, nav}: ViewProps<ConfigItemViewParams>) => {
    const t = useT(toolFormCatalog, configItemsCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const tools = toolsOf(writer.agent)
    // A function tool is addressed by its name, so a saved rename moves the address.
    const [item, setItem] = useState(params.item)
    const saved = asObj(tools[toolItemIndex(tools, item)])
    const [edits, setEdits] = useState<ToolEdits>({})
    const tool = withEdits(saved ?? {}, edits)
    const dirty = stableStringify(tool) !== stableStringify(saved ?? {})
    const fields = toolFields(tool)
    const labelOf = (field: ToolField) => {
        const key = LABEL[field.name]
        return key ? t(key) : readable(field.name)
    }
    const missing = fields.find(isFieldMissing)
    const {name, typeLabel} = describeTool(saved ?? tool)
    useViewTitle(name)
    useViewForm({
        dirty,
        blocked: missing ? t("entityUi.toolForm.fillField", {field: labelOf(missing)}) : null,
        leaveDescription: t("entityUi.configItems.saveOrDiscardDraft"),
        save: async () => {
            let found = false
            const written = writer.update((agent) => {
                const list = toolsOf(agent)
                const index = toolItemIndex(list, item)
                const current = asObj(list[index])
                if (!current) return agent
                found = true
                const next = withEdits(current, edits)
                setItem(toolItemRef(next, index))
                return {...agent, tools: list.map((entry, i) => (i === index ? next : entry))}
            })
            return written && found
        },
        ...(saved && !writer.readOnly ? {} : {actionRow: false as const}),
    })
    if (!saved)
        return (
            <RemovedItemState
                icon={<WrenchIcon />}
                message={t("entityUi.toolForm.toolRemoved")}
                onBack={nav.cancel}
            />
        )

    const fixed = fields.filter((field) => field.kind === "fixed")
    return (
        <PaneBody>
            {writer.readOnly ? <ReadOnlyAgentBanner /> : null}
            <ItemHero
                mark={
                    <IconTile size={40}>
                        <WrenchIcon />
                    </IconTile>
                }
                title={name}
                meta={typeLabel}
            />
            {fields.map((field) => {
                if (field.kind === "fixed") return null
                const label = labelOf(field)
                const control = (
                    <ToolFieldControl
                        field={field}
                        label={label}
                        disabled={writer.readOnly}
                        onChange={(value) =>
                            setEdits((prev) => ({
                                ...prev,
                                [field.path.join(".")]: {path: field.path, value},
                            }))
                        }
                    />
                )
                return field.kind === "switch" ? (
                    <Field key={field.name} label={label} labelEnd={control}>
                        {null}
                    </Field>
                ) : (
                    <Field
                        key={field.name}
                        label={label}
                        error={
                            dirty && isFieldMissing(field)
                                ? t("entityUi.toolForm.required")
                                : undefined
                        }
                    >
                        {control}
                    </Field>
                )
            })}
            {fixed.length ? (
                <ListGroup aria-label={t("entityUi.toolForm.fixedSettings")}>
                    {fixed.map((field) => (
                        <ListRow
                            key={field.name}
                            title={labelOf(field)}
                            end={{kind: "locked", reason: t("entityUi.toolForm.fixedReason")}}
                        />
                    ))}
                </ListGroup>
            ) : null}
        </PaneBody>
    )
}

/** One control. `id` and the aria props come from the `Field` around it. */
const ToolFieldControl = ({
    field,
    label,
    disabled,
    onChange,
    ...aria
}: {
    field: Exclude<ToolField, {kind: "fixed"}>
    label: string
    disabled: boolean
    onChange: (value: unknown) => void
    id?: string
    "aria-describedby"?: string
    "aria-invalid"?: boolean
}): ReactElement => {
    const t = useT(toolFormCatalog)
    switch (field.kind) {
        case "text":
            return field.long ? (
                <AutosizeTextarea
                    {...aria}
                    value={field.value}
                    autoSize={{minRows: 2, maxRows: 6}}
                    disabled={disabled}
                    onChange={(event) => onChange(event.target.value || undefined)}
                />
            ) : (
                <Input
                    {...aria}
                    value={field.value}
                    disabled={disabled}
                    onChange={(event) => onChange(event.target.value)}
                />
            )
        case "number":
            return (
                <Input
                    {...aria}
                    type="number"
                    value={field.value ?? ""}
                    disabled={disabled}
                    onChange={(event) =>
                        onChange(event.target.value === "" ? null : Number(event.target.value))
                    }
                />
            )
        case "switch":
            return (
                <Switch
                    checked={field.value}
                    disabled={disabled}
                    aria-label={label}
                    onCheckedChange={onChange}
                />
            )
        case "permission":
            return (
                <PermissionPolicySelect
                    id={aria.id}
                    value={field.value}
                    disabled={disabled}
                    onChange={(value) => onChange(value === "inherit" ? undefined : value)}
                    options={[
                        {value: "allow", title: t("entityUi.toolForm.permissionAllow")},
                        {value: "ask", title: t("entityUi.toolForm.permissionAsk")},
                        {value: "deny", title: t("entityUi.toolForm.permissionOff")},
                        {value: "inherit", title: t("entityUi.toolForm.permissionInherit")},
                    ]}
                />
            )
    }
}

export default ConfigItemViewBody
