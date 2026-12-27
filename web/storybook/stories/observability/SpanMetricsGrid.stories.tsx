import type {Meta, StoryObj} from "@storybook/nextjs"
import {expect, userEvent, waitFor, within} from "storybook/test"

import SpanMetricsGrid from "../../../packages/agenta-observability-ui/src/traceDrawer/SpanMetricsGrid"

type Span = Parameters<typeof SpanMetricsGrid>[0]["span"]

/**
 * The trace drawer side panel's metrics grid: label over value, two columns. The model and the
 * token total each open a hover card. Presentational: every value comes from the span.
 */
const meta = {
    title: "@agenta/observability-ui/TraceDrawer/SpanMetricsGrid",
    component: SpanMetricsGrid,
    parameters: {
        layout: "padded",
        docs: {
            description: {
                component:
                    "The top of the trace drawer side panel. Hover the model for its provider, harness and thinking level, and the tokens for the input, cache and output breakdown.\n\n**Used in:** the trace drawer on /m.",
            },
        },
    },
    decorators: [
        (Story) => (
            <div style={{width: 320}}>
                <Story />
            </div>
        ),
    ],
} satisfies Meta<typeof SpanMetricsGrid>

export default meta
type Story = StoryObj<typeof meta>

const span = (spanType: string, ag: Record<string, unknown>, extra: object = {}): Span =>
    ({
        trace_id: "trace-1",
        span_id: "span-1",
        span_name: spanType,
        span_type: spanType,
        status_code: "STATUS_CODE_OK",
        start_time: "2026-12-08T09:00:00Z",
        end_time: "2026-12-08T09:01:12Z",
        attributes: {ag},
        ...extra,
    }) as unknown as Span

const metrics = {
    duration: {cumulative: 72000},
    costs: {cumulative: {total: 1.84}},
    tokens: {
        cumulative: {
            total: 2_140_000,
            prompt: 2_100_000,
            completion: 40_000,
            cache_read: 1_900_000,
            cache_creation: 120_000,
        },
    },
}

export const AgentRoot: Story = {
    args: {
        span: span("workflow", {
            data: {
                parameters: {
                    agent: {
                        harness: {kind: "claude"},
                        llm: {
                            model: "claude-opus-5-5",
                            provider: "anthropic",
                            extras: {reasoning_effort: "high"},
                        },
                    },
                },
            },
            metrics,
        }),
    },
    play: async ({canvasElement}) => {
        await userEvent.hover(within(canvasElement).getByTestId("span-model"))
        // The same text is also in the trigger's screen reader description, so read the open card.
        const card = await waitFor(() => {
            const open = canvasElement.ownerDocument.querySelector<HTMLElement>(
                '[data-slot="hover-card-content"]',
            )
            if (!open) throw new Error("The model card did not open")
            return open
        })
        await expect(within(card).getByText("Claude Code")).toBeVisible()
        await expect(within(card).getByText("high")).toBeVisible()
    },
}

export const LlmCall: Story = {
    args: {
        span: span("chat", {
            meta: {request: {model: "gemini-4-neon"}, system: "google"},
            metrics: {
                duration: {cumulative: 2400},
                costs: {incremental: {total: 0.0021}},
                tokens: {incremental: {total: 1234, prompt: 1000, completion: 234}},
            },
        }),
    },
}

export const LongModelName: Story = {
    args: {
        span: span("chat", {
            meta: {
                request: {model: "bedrock/us.anthropic.claude-opus-5-5-20261101-v1:0"},
                system: "bedrock",
            },
            metrics,
        }),
    },
}

export const ToolSpan: Story = {
    args: {
        span: span("tool", {metrics: {duration: {cumulative: 180}}}, {span_name: "Write"}),
    },
}
