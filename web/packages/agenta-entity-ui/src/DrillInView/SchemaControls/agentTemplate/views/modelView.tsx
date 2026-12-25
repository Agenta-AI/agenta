import {PaneBody, PaneFooter} from "@agenta/ui/pane"
import {ManageProvidersButton, ModelPickerList} from "@agenta/ui/select-llm-provider"
import {defineView} from "@agenta/ui/view-stack"

import {providerListView} from "../../../../secretProvider/views/providerViews"

import {lazyView} from "./lazyView"

export type ModelViewParams = Record<string, never>

/** The models the agent can run, by connection. A pick applies at once. */
export const modelView = defineView<ModelViewParams>({
    id: "agent.model",
    apply: "immediate",
    Component: lazyView(
        () => import("./ModelViewBody"),
        ({nav}) => (
            <PaneBody mode="fill">
                <ModelPickerList
                    state={{kind: "loading"}}
                    // The view brings its own list, so a search typed here would be lost.
                    disabled
                    onChange={() => undefined}
                />
                <PaneFooter
                    row={
                        <ManageProvidersButton
                            onClick={() => void nav.push?.(providerListView, {}, {kind: "project"})}
                        />
                    }
                />
            </PaneBody>
        ),
    ),
})
