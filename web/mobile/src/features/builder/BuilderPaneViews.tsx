import type {MutableRefObject, ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import {ViewStackHost} from "@agenta/ui/view-stack"

import {StackGuards} from "../agent-layout/StackGuards"
import {PageViewStackGuard, type PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {SessionWorkspaceDrawers} from "../chat/SessionWorkspaceDrawers"

/** The views that the Builder's chat opens (a model provider, an integration), over the chat. */
export const BuilderPaneViews = ({
    guardRef,
    children,
}: {
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    children: ReactNode
}) => (
    <ViewStackHost rootTitle={useT(builderAskCatalog)("builder.ask.pane")}>
        <StackGuards />
        <PageViewStackGuard guardRef={guardRef} />
        {children}
        <SessionWorkspaceDrawers />
    </ViewStackHost>
)
