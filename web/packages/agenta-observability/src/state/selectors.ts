import {
    formatCurrency,
    formatLatency,
    formatTokenUsage,
    splitTokenUsage,
} from "@agenta/shared/utils"
import {formatLocalDateTime} from "@agenta/shared/utils/dateTime"
import {atom} from "jotai"
import {atomFamily} from "jotai-family"

import type {TraceSpanNode} from "../core/traceSpan"

// Minimal runtime shape of `attributes.ag` (backend extra="allow" data).
interface AgMetricBuckets {
    total?: number
    prompt?: number
    completion?: number
    [key: string]: unknown
}

interface AgAttributes {
    metrics?: {
        tokens?: {cumulative?: AgMetricBuckets; incremental?: AgMetricBuckets}
        costs?: {cumulative?: AgMetricBuckets; incremental?: AgMetricBuckets}
        duration?: {cumulative?: number}
        [key: string]: unknown
    }
    data?: {
        inputs?: unknown
        outputs?: unknown
        internals?: unknown
        parameters?: unknown
        [key: string]: unknown
    }
    meta?: {
        configuration?: unknown
        usage?: {input_tokens_includes_cache?: boolean | string}
        [key: string]: unknown
    }
    node?: {type?: string; [key: string]: unknown}
    [key: string]: unknown
}

const getAg = (span?: TraceSpanNode) => span?.attributes?.ag as AgAttributes | undefined

// Metric extraction helpers ----------------------------------------------------
const getTokenMetrics = (span?: TraceSpanNode) => getAg(span)?.metrics?.tokens ?? null

export const getTokens = (span?: TraceSpanNode) => {
    const tokens = getTokenMetrics(span)
    return tokens?.cumulative?.total ?? tokens?.incremental?.total ?? null
}

const getPromptTokens = (span?: TraceSpanNode) => {
    const tokens = getTokenMetrics(span)
    return tokens?.cumulative?.prompt ?? tokens?.incremental?.prompt ?? null
}

const getCompletionTokens = (span?: TraceSpanNode) => {
    const tokens = getTokenMetrics(span)
    return tokens?.cumulative?.completion ?? tokens?.incremental?.completion ?? null
}

/**
 * The span's tokens as input, cache read, cache write and output, or null without cache counts.
 * Reads one bucket, the roll-up when the span has one, so the parts add up to its total.
 */
export const getTokenBreakdown = (span?: TraceSpanNode) => {
    const tokens = getTokenMetrics(span)
    const bucket = tokens?.cumulative ?? tokens?.incremental
    if (!bucket) return null
    const num = (value: unknown) => (typeof value === "number" ? value : undefined)
    return splitTokenUsage({
        prompt: num(bucket.prompt),
        completion: num(bucket.completion),
        cacheRead: num(bucket.cache_read),
        cacheWrite: num(bucket.cache_creation),
        total: num(bucket.total),
        inputIncludesCache: getAg(span)?.meta?.usage?.input_tokens_includes_cache,
    })
}

export const getCost = (span?: TraceSpanNode) => {
    const costs = getAg(span)?.metrics?.costs
    return costs?.cumulative?.total ?? costs?.incremental?.total ?? null
}

export const getLatency = (span?: TraceSpanNode) =>
    getAg(span)?.metrics?.duration?.cumulative ?? null

export const getTraceInputs = (span?: TraceSpanNode) => getAg(span)?.data?.inputs ?? null

// A streamed agent run's ROOT span returns a generator, so its `ag.data.outputs` is the
// generator object's repr (`<async_generator object ... at 0x...>`), not the reply — the span
// is closed before the stream produces text. The real assistant output lives on the nested
// `agent`-type span (`invoke_agent`).
const GENERATOR_REPR = /^<(?:async_)?generator object/

const spanOutputs = (span: TraceSpanNode): unknown => getAg(span)?.data?.outputs

export const getTraceOutputs = (span?: TraceSpanNode): unknown => {
    if (!span) return null
    // Prefer the nested agent span's output (the assistant's reply) over the root's generator.
    let agentOutput: unknown
    const visit = (node: TraceSpanNode) => {
        if (agentOutput !== undefined) return
        if (node.span_type === "agent") {
            const out = spanOutputs(node)
            if (out !== undefined && out !== null) agentOutput = out
        }
        childSpans(node).forEach(visit)
    }
    visit(span)
    if (agentOutput !== undefined) return agentOutput

    const own = spanOutputs(span) ?? null
    return typeof own === "string" && GENERATOR_REPR.test(own) ? null : own
}

// A built tree carries `children`; a raw API span nests its children in a `spans` map.
const childSpans = (node: TraceSpanNode): TraceSpanNode[] => {
    if (node.children?.length) return node.children as TraceSpanNode[]
    const nested = node.spans
    if (!nested) return []
    return Object.values(nested).flatMap((child) => child) as TraceSpanNode[]
}

/** The span's own outputs, or, when it has none, the same derived output the traces table shows. */
export const getSpanDisplayOutputs = (span?: TraceSpanNode): unknown => {
    if (!span) return null
    const own = spanOutputs(span)
    const meaningful =
        own !== undefined && own !== null && !(typeof own === "string" && GENERATOR_REPR.test(own))
    return meaningful ? own : getTraceOutputs(span)
}

// Model info -------------------------------------------------------------------
/** The model a span ran, with its provider, agent harness id and thinking level when known. */
export interface SpanModelInfo {
    model: string
    provider: string | null
    /** The raw harness id (`pi_core`, `claude`, `codex`, or `pi` from the runner's agent span). */
    harness: string | null
    /** The stored reasoning effort, for example `high`. */
    thinking: string | null
}

const readText = (value: unknown, ...path: string[]): string | null => {
    let node = value
    for (const key of path) {
        if (!node || typeof node !== "object") return null
        node = (node as Record<string, unknown>)[key]
    }
    return typeof node === "string" && node.trim() ? node : null
}

// The runner stamps the harness as `gen_ai.agent.name` on the nested `invoke_agent` span; the
// workflow root's own config stopped carrying `agent.harness`.
const agentNameBelow = (span: TraceSpanNode): string | null => {
    for (const child of childSpans(span)) {
        const name =
            (child.span_type === "agent"
                ? readText(child.attributes, "gen_ai", "agent", "name")
                : null) ?? agentNameBelow(child)
        if (name) return name
    }
    return null
}

/**
 * The span's model info, or null when the span has no model. Reads the LLM call
 * (`ag.meta.request.model`), then the agent workflow root (`ag.data.parameters.agent.llm`), then a
 * prompt app. Ingestion moves a prompt app's `ag.meta.configuration` to `ag.data.parameters`, so
 * its model is stored at `ag.data.parameters.prompt.llm_config.model`; the unmoved
 * `ag.meta.configuration` is next. An evaluator workflow and its LLM client store a flat
 * `ag.data.parameters.model`, the last fallback. The provider is `ag.meta.system`, then the
 * Logfire `ag.meta.provider.name`, then the OpenInference string `ag.meta.provider`.
 */
export const getSpanModelInfo = (span?: TraceSpanNode): SpanModelInfo | null => {
    const ag = getAg(span)
    if (!span || !ag) return null
    const parameters = ag.data?.parameters
    const model =
        readText(ag.meta, "request", "model") ??
        readText(parameters, "agent", "llm", "model") ??
        readText(parameters, "prompt", "llm_config", "model") ??
        readText(ag.meta, "configuration", "prompt", "llm_config", "model") ??
        readText(ag.meta, "configuration", "model") ??
        readText(parameters, "model")
    if (!model) return null
    return {
        model,
        provider:
            readText(ag.meta, "system") ??
            readText(ag.meta, "provider", "name") ??
            readText(ag.meta, "provider") ??
            readText(parameters, "agent", "llm", "provider"),
        harness:
            readText(parameters, "agent", "harness", "kind") ??
            readText(span.attributes, "gen_ai", "agent", "name") ??
            agentNameBelow(span),
        thinking: readText(parameters, "agent", "llm", "extras", "reasoning_effort"),
    }
}

// General attribute helpers ----------------------------------------------------
const getAgMetaConfiguration = (span?: TraceSpanNode) => getAg(span)?.meta?.configuration ?? null

export const getAgData = (span?: TraceSpanNode) => getAg(span)?.data ?? null

export const getAgDataInputs = (span?: TraceSpanNode) => getAgData(span)?.inputs ?? null

export const getAgDataOutputs = (span?: TraceSpanNode) => getAgData(span)?.outputs ?? null

const getAgDataInternals = (span?: TraceSpanNode) => getAgData(span)?.internals ?? null

const getAgDataParameters = (span?: TraceSpanNode) => getAgData(span)?.parameters ?? null

const getAgNodeType = (span?: TraceSpanNode) => getAg(span)?.node?.type ?? null

const getSpanException = (span?: TraceSpanNode) =>
    span?.events?.find((event) => event.name === "exception") ?? null

// Raw metric selectors ---------------------------------------------------------
export const spanStartTimeAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => formatLocalDateTime(span?.start_time)),
)

export const spanEndTimeAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => formatLocalDateTime(span?.end_time)),
)

export const spanMetaConfigurationAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => getAgMetaConfiguration(span)),
)

export const spanDataInputsAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => getAgDataInputs(span)),
)

export const spanDataOutputsAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => getAgDataOutputs(span)),
)

export const spanDataInternalsAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => getAgDataInternals(span)),
)

export const spanDataParametersAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => getAgDataParameters(span)),
)

export const spanNodeTypeAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => getAgNodeType(span)),
)

export const spanExceptionAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => getSpanException(span)),
)

// Formatted metric selectors ---------------------------------------------------
export const formattedSpanTokensAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => formatTokenUsage(getTokens(span))),
)

export const formattedSpanPromptTokensAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => formatTokenUsage(getPromptTokens(span))),
)

export const formattedSpanCompletionTokensAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => formatTokenUsage(getCompletionTokens(span))),
)

export const formattedSpanCostAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => formatCurrency(getCost(span))),
)

export const formattedSpanLatencyAtomFamily = atomFamily((span?: TraceSpanNode) =>
    atom(() => {
        const latency = getLatency(span)
        return formatLatency(latency != null ? latency / 1000 : null)
    }),
)
