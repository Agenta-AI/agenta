/**
 * Per-item presentation classifiers: each `describe*` maps a raw config item (tool / MCP / skill /
 * instructions file) to an {@link ItemDescriptor} (name, description, tags). Kept beside the
 * predicates they rely on (`isFunctionTool`, `isStaticSkill`) so registry, rows, and drawers agree.
 */
import type {ReactElement} from "react"

import {createT} from "@agenta/i18n"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import itemDescriptorsCatalog from "@agenta/i18n/catalogs/entityUi.itemDescriptors"
import {humanizeActionKey, stripStaticSkillPrefix} from "@agenta/shared/utils"
import {GraphIcon, WrenchIcon} from "@agenta/ui/icons"
import {CodeIcon, GlobeIcon, PlugsIcon} from "@phosphor-icons/react"

import {SKILL_NAME_PATTERN} from "../skillName"
import {parseGatewayEntry, type ToolObj} from "../toolUtils"

const tNow = createT(configItemsCatalog, itemDescriptorsCatalog)

/** What a config item is called, and the tags that tell two alike items apart. */
export interface ItemDescriptor {
    name: string
    description?: string
    tags: string[]
}

export interface ToolDescriptor extends ItemDescriptor {
    /** The glyph of its row and of its view. */
    icon: ReactElement
    /** The entry names no app. */
    unknown?: boolean
}

/** Read the function name of a tool object (the gateway slug for Composio tools). */
export function toolName(tool: unknown): string | undefined {
    if (!tool || typeof tool !== "object") return undefined
    const fn = (tool as Record<string, unknown>).function
    if (!fn || typeof fn !== "object") return undefined
    const name = (fn as Record<string, unknown>).name
    return typeof name === "string" ? name : undefined
}

/** Slug a `type:"reference"` tool targets (undefined for any other tool). Dedupes referenced
 * workflows; ignores gateway function names so a same-named gateway tool can't shadow a workflow. */
export function toolReferenceSlug(tool: unknown): string | undefined {
    if (!tool || typeof tool !== "object") return undefined
    const t = tool as Record<string, unknown>
    if (t.type !== "reference") return undefined
    return typeof t.slug === "string" ? (t.slug as string) : undefined
}

export function isBuiltinPayloadMatch(tool: unknown, payload: ToolObj): boolean {
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) return false
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false

    const toolObj = tool as Record<string, unknown>
    const payloadObj = payload as Record<string, unknown>

    if (typeof payloadObj.type === "string" && toolObj.type === payloadObj.type) return true
    if (typeof payloadObj.name === "string" && toolObj.name === payloadObj.name) return true

    const payloadKeys = Object.keys(payloadObj)
    return (
        payloadKeys.length === 1 &&
        payloadKeys[0] !== "type" &&
        payloadKeys[0] !== "name" &&
        payloadKeys[0] in toolObj
    )
}

/** Whether a tool has an editable OpenAI-style `function` (vs a bare builtin `type`). */
export function isFunctionTool(tool: unknown): boolean {
    if (!tool || typeof tool !== "object") return false
    const fn = (tool as Record<string, unknown>).function
    return Boolean(fn && typeof fn === "object")
}

/** Whether a tool is a `type:"reference"` workflow tool (#4860) — edited via its own detail view. */
export function isReferenceTool(tool: unknown): boolean {
    return Boolean(asObj(tool)?.type === "reference")
}

/** Uppercase the first character (leaves the rest untouched). */
function capitalizeFirst(value: string): string {
    return value ? value.charAt(0).toUpperCase() + value.slice(1) : value
}

/** A tool's name, description, tags and glyph. */
export function describeTool(tool: unknown): ToolDescriptor {
    const t = (tool ?? {}) as Record<string, unknown>
    const fn = asObj(t.function)
    const description = typeof fn?.description === "string" ? fn.description : undefined

    // Before the built-in fallback, which would take a referenced workflow (#4860) as its own.
    if (t.type === "reference") {
        const slug = typeof t.slug === "string" ? t.slug : undefined
        const refName = typeof t.name === "string" ? t.name : undefined
        return {
            name: refName ?? slug ?? tNow("entityUi.itemDescriptors.workflowTool"),
            description: typeof t.description === "string" ? t.description : undefined,
            tags: [tNow("entityUi.itemDescriptors.workflowTag")],
            icon: <GraphIcon />,
        }
    }

    // A gateway entry: a whole integration, or one third-party action (canonical or legacy slug).
    const entry = parseGatewayEntry(t)
    if (entry?.kind === "connection") {
        const {integration} = entry.connection
        return {name: capitalizeFirst(integration), tags: [integration], icon: <PlugsIcon />}
    }
    if (entry) {
        const {action, integration} = entry.action
        return {
            // The key often repeats the integration (GITHUB_ADD_...): the helper drops the prefix.
            name: humanizeActionKey(action, integration),
            description: description ? capitalizeFirst(description) : undefined,
            tags: [integration],
            icon: <PlugsIcon />,
        }
    }

    // An integration entry that names no app.
    if (t.type === "gateway_connection")
        return {
            name: tNow("entityUi.configItems.other"),
            tags: [],
            icon: <PlugsIcon />,
            unknown: true,
        }

    // Built-in / provider tool: a bare `type` with no editable `function`.
    if (!fn) {
        // Provider built-ins such as {type:"web_search_preview"} carry no name, so their `type`
        // is the name. (Harness built-ins are always active and never reach the list.)
        const type =
            typeof t.type === "string" && t.type !== "function"
                ? t.type
                : Object.keys(t).find((k) => k !== "type" && k !== "function")
        return {
            name:
                (typeof t.name === "string" && t.name) ||
                type ||
                tNow("entityUi.itemDescriptors.builtInTool"),
            tags: [tNow("entityUi.itemDescriptors.builtInTag")],
            icon: type?.startsWith("web_search") ? <GlobeIcon /> : <WrenchIcon />,
        }
    }

    // Function definition (custom inline tool).
    return {
        name: typeof fn.name === "string" ? fn.name : tNow("entityUi.itemDescriptors.tool"),
        description,
        tags: [tNow("entityUi.itemDescriptors.definitionTag")],
        icon: <CodeIcon />,
    }
}

export function describeMcp(server: unknown): ItemDescriptor {
    const s = asObj(server)
    const url = asObj(s?.connection)?.url
    return {
        name:
            typeof s?.name === "string" && s.name
                ? s.name
                : tNow("entityUi.itemDescriptors.mcpServer"),
        description: typeof url === "string" ? url : undefined,
        tags: [],
    }
}

export function asObj(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined
}

/**
 * A skills entry is either an inline SKILL.md package or an `@ag.embed` reference (which the
 * backend inlines). Embed refs carry the marker at the top level and must round-trip intact, so
 * they're edited JSON-only rather than through the structured form.
 */
export function isEmbedRefSkill(skill: unknown): boolean {
    return Boolean(
        skill && typeof skill === "object" && "@ag.embed" in (skill as Record<string, unknown>),
    )
}

/** The reserved slug namespace for static (Agenta-owned) skills (mirrors the backend `__ag__*`). */
const STATIC_SKILL_SLUG_PREFIX = "__ag__"

/** The slug an `@ag.embed` entry points at (a `workflow` or pinned `workflow_revision` reference). */
export function staticEmbedSlug(skill: Record<string, unknown>): string | undefined {
    const refs = asObj(asObj(skill["@ag.embed"])?.["@ag.references"])
    if (!refs) return undefined
    const slug = asObj(refs.workflow)?.slug ?? asObj(refs.workflow_revision)?.slug
    return typeof slug === "string" ? slug : undefined
}

/** Display name for an embedded skill: the embed's sibling `name`, else the referenced workflow's
 * `name`. Callers fall back to the slug when this is undefined. */
export function staticEmbedName(skill: Record<string, unknown>): string | undefined {
    if (typeof skill.name === "string" && skill.name) return skill.name
    const refs = asObj(asObj(skill["@ag.embed"])?.["@ag.references"])
    const wfName = asObj(refs?.workflow)?.name ?? asObj(refs?.workflow_revision)?.name
    return typeof wfName === "string" && wfName ? wfName : undefined
}

/**
 * The name a skill is invoked by: the SKILL.md `name` the runner materializes it under, NOT the
 * registry slug. A registry skill's slug carries a random suffix (`review-pr-3f2a`) that only
 * keeps the workflow unique; its embed's sibling `name` is the skill's own name.
 *
 * An embed with no usable name falls back to its slug only when that slug is itself shaped like a
 * skill name. Agenta's built-in slugs (`__ag__…`, the older `_agenta.…`) never are, and the only
 * built-in entries saved without a name point at the retired getting-started stub, so those get
 * no command at all rather than a slug nobody should type.
 */
export function skillCommandName(skill: unknown): string | undefined {
    const s = asObj(skill)
    if (!s) return undefined
    const name = isEmbedRefSkill(s) ? staticEmbedName(s) : s.name
    if (typeof name === "string" && SKILL_NAME_PATTERN.test(name)) return name
    const slug = isEmbedRefSkill(s) ? staticEmbedSlug(s) : undefined
    return slug && SKILL_NAME_PATTERN.test(slug) ? slug : undefined
}

/** A pinned revision's version, when the embed references a `workflow_revision`. */
export function embedRevisionVersion(skill: Record<string, unknown>): string | undefined {
    const refs = asObj(asObj(skill["@ag.embed"])?.["@ag.references"])
    const version = asObj(refs?.workflow_revision)?.version
    return typeof version === "string" ? version : undefined
}

/**
 * Whether a skill entry is static (Agenta-owned) and so read-only for the author. The reliable client-side
 * signal is the reserved `__ag__` slug prefix on the embed's referenced workflow (or pinned
 * revision); a resolved object carrying `flags.is_static === true` counts too.
 */
export function isStaticSkill(skill: unknown): boolean {
    const s = asObj(skill)
    if (!s) return false
    const slug = staticEmbedSlug(s)
    if (slug && slug.startsWith(STATIC_SKILL_SLUG_PREFIX)) return true
    return asObj(s.flags)?.is_static === true
}

/** A skill's one name (its slug, as written), without the reserved `__ag__` prefix a built-in carries. */
const titleOf = (value: string | undefined) => (value ? stripStaticSkillPrefix(value) : undefined)

export function describeSkill(skill: unknown): ItemDescriptor {
    const s = asObj(skill) ?? {}
    const reference = titleOf(staticEmbedName(s)) || titleOf(staticEmbedSlug(s))
    // "Agenta", the word the skill picker uses for a built-in skill.
    if (isStaticSkill(s))
        return {
            name: reference || tNow("entityUi.itemDescriptors.agentaSkill"),
            tags: ["Agenta"],
        }
    const description = typeof s.description === "string" ? s.description : undefined
    // Following the head is the default and says nothing; only a pin is worth a tag.
    if (isEmbedRefSkill(s))
        return {
            name: reference || tNow("entityUi.itemDescriptors.skillReference"),
            description,
            tags: embedRevisionVersion(s) ? [tNow("entityUi.itemDescriptors.pinned")] : [],
        }
    return {
        name:
            (typeof s.name === "string" && titleOf(s.name)) ||
            tNow("entityUi.itemDescriptors.skill"),
        description,
        tags: [],
    }
}

/** Strip Markdown syntax to a short plain-text preview for an instructions file row. */
export function mdPreview(md: string, maxLength = 140): string {
    return (md ?? "")
        .replace(/```[\s\S]*?```/g, " ") // fenced code blocks
        .replace(/^#{1,6}\s+/gm, "") // heading markers
        .replace(/^\s*[-*+]\s+/gm, "") // bullet list markers (so "- Greet…" reads as prose)
        .replace(/^\s*\d+\.\s+/gm, "") // numbered list markers
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // links/images → their text
        .replace(/[*_`>#]/g, "") // inline emphasis / quote chars
        .replace(/\s+/g, " ") // collapse newlines + runs of whitespace
        .trim()
        .slice(0, maxLength)
}
