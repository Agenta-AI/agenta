import {describe, expect, it} from "vitest"

import type {TraceSpanNode} from "../../src/core/traceSpan"
import {getSpanModelInfo} from "../../src/state/selectors"

const span = (partial: Record<string, unknown>): TraceSpanNode =>
    ({span_id: "id", span_name: "span", ...partial}) as unknown as TraceSpanNode

// The agent workflow root as the API stores it: the model config under `ag.data.parameters`.
const agentRoot = (agent: Record<string, unknown>, partial: Record<string, unknown> = {}) =>
    span({span_type: "workflow", attributes: {ag: {data: {parameters: {agent}}}}, ...partial})

// The runner's `invoke_agent` span: the harness as top-level `gen_ai.agent.name`.
const agentSpan = (name: string) =>
    span({span_id: "a", span_type: "agent", attributes: {ag: {}, gen_ai: {agent: {name}}}})

describe("getSpanModelInfo", () => {
    it("reads an LLM call's model and provider", () => {
        const llm = span({
            span_type: "chat",
            attributes: {ag: {meta: {request: {model: "gemini-4-neon"}, system: "google"}}},
        })
        expect(getSpanModelInfo(llm)).toEqual({
            model: "gemini-4-neon",
            provider: "google",
            harness: null,
            thinking: null,
        })
    })

    it("reads an agent root's model, provider, harness and thinking level", () => {
        const root = agentRoot({
            harness: {kind: "codex"},
            llm: {model: "gpt-6.1-sol", provider: "openai", extras: {reasoning_effort: "high"}},
        })
        expect(getSpanModelInfo(root)).toEqual({
            model: "gpt-6.1-sol",
            provider: "openai",
            harness: "codex",
            thinking: "high",
        })
    })

    it("takes the harness from the nested agent span when the root config has none", () => {
        const children = [span({span_id: "w", children: [agentSpan("claude")]})]
        const root = agentRoot({llm: {model: "opus", provider: "anthropic"}}, {children})
        expect(getSpanModelInfo(root)?.harness).toBe("claude")
    })

    it("finds the nested agent span in an API `spans` map too", () => {
        const root = agentRoot({llm: {model: "opus"}}, {spans: {invoke_agent: agentSpan("pi")}})
        expect(getSpanModelInfo(root)?.harness).toBe("pi")
    })

    it("reads a prompt app's model where ingestion stores its configuration", () => {
        // Ingestion moves `ag.meta.configuration` to `ag.data.parameters`.
        const app = span({
            span_type: "workflow",
            attributes: {ag: {data: {parameters: {prompt: {llm_config: {model: "gpt-4o"}}}}}},
        })
        expect(getSpanModelInfo(app)?.model).toBe("gpt-4o")
    })

    it("reads an evaluator's flat `ag.data.parameters.model` last", () => {
        const evaluator = (spanName: string, spanType: string) =>
            span({
                span_name: spanName,
                span_type: spanType,
                attributes: {
                    ag: {data: {parameters: {model: "gpt-4.1-nano", prompt_template: []}}},
                },
            })
        expect(getSpanModelInfo(evaluator("auto_ai_critique_v0", "workflow"))?.model).toBe(
            "gpt-4.1-nano",
        )
        expect(getSpanModelInfo(evaluator("litellm_client", "chat"))?.model).toBe("gpt-4.1-nano")
    })

    it("falls back to an unmoved `ag.meta.configuration` model", () => {
        const app = span({attributes: {ag: {meta: {configuration: {model: "gpt-4o"}}}}})
        expect(getSpanModelInfo(app)?.model).toBe("gpt-4o")
    })

    it("reads the provider the Logfire adapter writes (`ag.meta.provider.name`)", () => {
        const llm = span({
            attributes: {ag: {meta: {request: {model: "gpt-4o"}, provider: {name: "openai"}}}},
        })
        expect(getSpanModelInfo(llm)?.provider).toBe("openai")
    })

    it("reads a string-valued `ag.meta.provider`", () => {
        const llm = span({
            attributes: {ag: {meta: {request: {model: "gpt-4o"}, provider: "openai"}}},
        })
        expect(getSpanModelInfo(llm)?.provider).toBe("openai")
    })

    it("returns null for a span with no model", () => {
        expect(getSpanModelInfo(span({span_type: "tool", attributes: {ag: {}}}))).toBeNull()
        expect(getSpanModelInfo(agentRoot({llm: {model: ""}}))).toBeNull()
        expect(getSpanModelInfo(undefined)).toBeNull()
    })
})
