import {useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import channelsPageCatalog from "@agenta/i18n/catalogs/channels.page"
import {PaneBody, PaneInnerView, useIsPanePhone} from "@agenta/ui/pane"
import {useSystemBack} from "@agenta/ui/view-stack"

import {ChannelList} from "./ChannelList"
import {EMPTY_CONNECTIONS, NOOP_ACTIONS} from "./helpers"
import {
    useChannelPanel,
    type ChannelsPanelRenderProps,
    type UseChannelPanelOptions,
} from "./useChannelPanel"

/** Drawn inside a `PaneRoot`, whose header and footer an open view takes. */
export interface AgentChannelsViewProps extends Pick<
    UseChannelPanelOptions,
    | "agentName"
    | "agentDescription"
    | "workspaceName"
    | "connections"
    | "loading"
    | "loadError"
    | "actions"
    | "hostedHandle"
    | "api"
    | "embed"
> {
    agentId: string
    /** The names of the agent's embeds; undefined while they are not known. */
    embedNames?: readonly string[]
    /** A manage view or connect steps opened or closed in place of the list. */
    onOpenViewChange?: (open: boolean) => void
}

/**
 * The Channels page of an agent, and the Channels tab of the agent's right panel. A row opens the
 * channel's manage view or its connect steps in place, under the breadcrumb "Channels › Slack".
 * Changes apply at once.
 */
export const AgentChannelsView = (props: AgentChannelsViewProps) => {
    const {
        agentId,
        connections = EMPTY_CONNECTIONS,
        loading = false,
        loadError = null,
        actions = NOOP_ACTIONS,
        hostedHandle,
        api,
        embed,
        embedNames,
        onOpenViewChange,
    } = props
    const {
        open,
        openRoute,
        panel,
        isOpen: viewOpen,
    } = useChannelPanel({
        ...props,
        renderPanel: (view) => (view.open ? <OpenChannelView {...view} /> : null),
    })
    useEffect(() => {
        onOpenViewChange?.(viewOpen)
    }, [viewOpen, onOpenViewChange])

    const list = useRef<HTMLDivElement>(null)
    // Read before the commit that hides the list with the row in it.
    const [opener, setOpener] = useState<Element | null>(null)
    const [wasOpen, setWasOpen] = useState(viewOpen)
    if (viewOpen !== wasOpen) {
        setWasOpen(viewOpen)
        if (viewOpen) setOpener(document.activeElement)
    }
    useEffect(() => {
        if (wasOpen || !opener) return
        setOpener(null)
        // A channel that was connected or removed has a new row.
        const back =
            opener instanceof HTMLElement && list.current?.contains(opener) ? opener : list.current
        back?.focus({preventScroll: true})
    }, [wasOpen, opener])
    return (
        <>
            {panel}
            {/* An open view takes the place of the list, which keeps its scroll. */}
            <div
                ref={list}
                tabIndex={-1}
                className={viewOpen ? "hidden" : "flex min-h-0 flex-1 flex-col outline-none"}
            >
                <PaneBody>
                    <ChannelList
                        agentId={agentId}
                        connections={connections}
                        loading={loading}
                        loadError={loadError}
                        onRetry={actions.reload}
                        hostedHandle={hostedHandle}
                        embedNames={embedNames}
                        onOpenPlatform={open}
                        onOpenConnection={(platform, connectionId) =>
                            openRoute({view: "manage", platform, connectionId})
                        }
                        onOpenApi={api ? () => openRoute({view: "api"}) : undefined}
                        onOpenEmbed={
                            embed ? () => openRoute({view: "embed", connectionId: null}) : undefined
                        }
                    />
                </PaneBody>
            </div>
        </>
    )
}

/** An open view in place of the list, under "Channels › {view}". */
const OpenChannelView = ({
    crumbs,
    actions,
    menu,
    onClose,
    onBack = onClose,
    children,
}: ChannelsPanelRenderProps) => {
    const t = useT(channelsPageCatalog)
    // A swipe from the edge goes one step back, as the arrow does.
    useSystemBack(useIsPanePhone() ? 1 : 0, "view", onBack)
    return (
        <PaneInnerView
            crumbs={[
                {
                    key: "channels",
                    title: {kind: "text", text: t("channels.page.title")},
                    onSelect: onClose,
                },
                ...crumbs,
            ]}
            actions={actions}
            menu={menu}
            onBack={onBack}
        >
            <PaneBody>
                <div
                    className="flex min-w-0 flex-1 flex-col"
                    data-testid="agent-channels-open-view"
                >
                    {children}
                </div>
            </PaneBody>
        </PaneInnerView>
    )
}
