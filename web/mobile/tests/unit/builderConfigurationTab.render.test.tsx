// @vitest-environment jsdom
/** The Builder's own Configuration tab draws a section's "Add skill" at the pane's foot. */
import type {ReactNode} from "react"

import {render, screen} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {expect, it, vi} from "vitest"

vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    return {
        builderAgentRevisionIdQueryAtom: atom({
            data: "builder-rev",
            isPending: false,
            errorUpdateCount: 0,
        }),
        builderAgentWorkflowIdAtom: atom("builder"),
    }
})
vi.mock("@agenta/entity-ui/drill-in", () => ({
    AgentConfigSkeleton: () => null,
    BUILDER_CONFIG_SCOPE: {},
}))
vi.mock("@/features/agent-layout/AgentConfigHost", () => ({
    AgentConfigHost: ({children}: {children: (section: object) => ReactNode}) =>
        children({shown: {key: "skills", title: "Skills"}, close: () => undefined}),
}))
vi.mock("@/features/builder-page/ReportPaneView", () => ({ReportPaneView: () => null}))
vi.mock("@/features/builder-page/PaneRequestedView", () => ({PaneRequestedView: () => null}))
vi.mock("@/features/chat/ConfigPane", async () => {
    const {PanePinnedAction} = await import("@agenta/ui/pane")
    return {
        ConfigPane: () => (
            <PanePinnedAction icon={null} label="Add skill" onSelect={() => undefined} />
        ),
    }
})

import {BuilderConfigurationTabContent} from "@/features/builder-page/BuilderConfigurationTabContent"

it("pins the section's action under the list, out of what scrolls", async () => {
    render(
        <Provider store={createStore()}>
            <BuilderConfigurationTabContent
                guardRef={{current: null}}
                projectId="p"
                viewRequest={null}
                onViewRequestTaken={() => undefined}
            />
        </Provider>,
    )
    const add = await screen.findByRole("button", {name: "Add skill"})
    expect(add.closest("[data-pane-view]")).toBeNull()
})
