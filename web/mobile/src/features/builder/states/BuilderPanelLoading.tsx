import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {PaneViewHeader} from "@agenta/ui/pane"
import {Plus} from "@phosphor-icons/react"

import {BuilderChatLoading} from "./BuilderChatLoading"

/** The Builder before its chat is known: the chat's header, then the shape of a new chat. */
export const BuilderPanelLoading = ({
    phone,
    onClose,
    composer,
}: {
    /** The chat covers the screen: its header has the way back. */
    phone?: boolean
    onClose: () => void
    /** `BuilderComposerLoading`, or `LazyBuilderComposer` while the code loads. */
    composer: ReactNode
}) => {
    const t = useT(builderPanelCatalog)
    return (
        <div className="flex h-full min-h-0 flex-col">
            <PaneViewHeader
                crumbs={[{key: "chat", title: {kind: "loading"}}]}
                onBack={phone ? onClose : undefined}
                actions={[
                    {
                        key: "new",
                        label: t("builder.panel.newChat"),
                        icon: <Plus aria-hidden />,
                        display: "button",
                        disabledReason: t("builder.panel.loading"),
                        onSelect: () => undefined,
                    },
                ]}
            />
            <div className="min-h-0 flex-1">
                <BuilderChatLoading composer={composer} />
            </div>
        </div>
    )
}
