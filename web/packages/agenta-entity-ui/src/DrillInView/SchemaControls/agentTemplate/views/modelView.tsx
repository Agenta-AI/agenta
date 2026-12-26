import {useT} from "@agenta/i18n"
import agentTemplateCatalog from "@agenta/i18n/catalogs/entityUi.agentTemplate"
import {PaneBody, PaneFooter} from "@agenta/ui/pane"
import {ManageProvidersButton, ModelPickerList} from "@agenta/ui/select-llm-provider"
import {defineView, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"

import {providerListView} from "../../../../secretProvider/views/providerViews"

import {lazyView} from "./lazyView"

export type ModelViewParams = Record<string, never>

const ModelViewLoading = ({nav}: ViewProps<ModelViewParams>) => {
    useViewTitle(useT(agentTemplateCatalog)("entityUi.agentTemplate.model"))
    return (
        <PaneBody mode="fill">
            {/* The view brings its own list, so a search typed here would be lost. */}
            <div inert className="flex min-h-0 flex-1 flex-col">
                <ModelPickerList state={{kind: "loading"}} onChange={() => undefined} />
            </div>
            <PaneFooter
                row={
                    <ManageProvidersButton
                        onClick={() => void nav.push?.(providerListView, {}, {kind: "project"})}
                    />
                }
            />
        </PaneBody>
    )
}

/** The models the agent can run, by connection. A pick applies at once. */
export const modelView = defineView<ModelViewParams>({
    id: "agent.model",
    apply: "immediate",
    Component: lazyView(
        () => import("./ModelViewBody"),
        (props) => <ModelViewLoading {...props} />,
    ),
})
