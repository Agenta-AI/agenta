/** The settings of a tool with no view of its own, as fields of a form. Pure. */
import {asObj, isFunctionTool} from "./itemDescriptors"

type Tool = Record<string, unknown>

/** Where a setting lives in the tool: a key, or a key inside one of its objects. */
type FieldPath = readonly string[]

interface FieldBase {
    path: FieldPath
    /** The wire name; the form words the ones it knows. */
    name: string
    required?: boolean
}

export type ToolField = FieldBase &
    (
        | {kind: "text"; value: string; long?: boolean}
        /** Null: the field is empty for now. */
        | {kind: "number"; value: number | null}
        | {kind: "switch"; value: boolean}
        | {kind: "permission"; value: "allow" | "ask" | "deny" | "inherit"}
        /** A value no field can show: it is listed, and Save keeps it. */
        | {kind: "fixed"}
    )

const permissionOf = ({permission}: Tool): ToolField => ({
    kind: "permission",
    path: ["permission"],
    name: "permission",
    value:
        permission === "allow" || permission === "ask" || permission === "deny"
            ? permission
            : "inherit",
})

const functionFields = (tool: Tool): ToolField[] => {
    const fn = asObj(tool.function) ?? {}
    const text = (key: string) => (typeof fn[key] === "string" ? fn[key] : "")
    return [
        {
            kind: "text",
            path: ["function", "name"],
            name: "name",
            value: text("name"),
            required: true,
        },
        {
            kind: "text",
            path: ["function", "description"],
            name: "description",
            value: text("description"),
            long: true,
        },
        permissionOf(tool),
        {
            kind: "switch",
            path: ["function", "parameters", "additionalProperties"],
            name: "additionalProperties",
            value: asObj(fn.parameters)?.additionalProperties === true,
        },
        {kind: "fixed", path: ["function", "parameters"], name: "parameters"},
    ]
}

export const toolFields = (tool: Tool): ToolField[] => {
    if (isFunctionTool(tool)) return functionFields(tool)
    const settings = Object.entries(tool)
        .filter(([key]) => key !== "type" && key !== "permission")
        .map(([key, value]): ToolField => {
            const base = {path: [key], name: key}
            if (value === null) return {...base, kind: "number", value}
            switch (typeof value) {
                case "string":
                    return {...base, kind: "text", value}
                case "number":
                    return {...base, kind: "number", value}
                case "boolean":
                    return {...base, kind: "switch", value}
                default:
                    return {...base, kind: "fixed"}
            }
        })
    return [...settings, permissionOf(tool)]
}

/** The tool with one setting written; undefined takes the setting out. Nothing else changes. */
export const withToolField = (tool: Tool, path: FieldPath, value: unknown): Tool => {
    const [key, ...rest] = path
    const next = {...tool}
    if (rest.length) next[key] = withToolField(asObj(tool[key]) ?? {}, rest, value)
    else if (value === undefined) delete next[key]
    else next[key] = value
    return next
}

export const isFieldMissing = (field: ToolField): boolean =>
    field.kind === "number"
        ? field.value === null
        : field.kind === "text" && Boolean(field.required) && !field.value.trim()
