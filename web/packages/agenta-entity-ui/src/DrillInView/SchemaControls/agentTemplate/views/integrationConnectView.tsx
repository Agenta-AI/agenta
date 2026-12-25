import {PaneBody} from "@agenta/ui/pane"
import {defineView} from "@agenta/ui/view-stack"

import type {ConnectionOwner} from "../../../../accounts/OwnerScopeField"
import type {CreatedConnection} from "../../../../gatewayTool/components/ConnectForm"

import {ConnectFormSkeleton} from "./ConnectFormSkeleton"
import {lazyView} from "./lazyView"

export interface IntegrationConnectViewParams {
    /** The app to connect. */
    integrationKey: string
    /**
     * Who may own the new connection; the first is the default. Two ask "Who can use it".
     * Absent, the connection is the project's.
     */
    owners?: ConnectionOwner[]
    /** Tells the opener which connection Connect made, so it adds exactly that one. */
    onCreated?: (created: CreatedConnection) => void
}

/**
 * Connect an app. Its target is always the project: Connect stores the connection there
 * at once. Adding it to an agent is a separate write by the view that opened this one.
 */
export const integrationConnectView = defineView<IntegrationConnectViewParams>({
    id: "integration.connect",
    apply: "on_save",
    section: "integrations",
    Component: lazyView(
        () => import("./IntegrationConnectViewBody"),
        ({params}) => (
            <PaneBody>
                <ConnectFormSkeleton askOwner={(params.owners?.length ?? 0) > 1} />
            </PaneBody>
        ),
    ),
})
