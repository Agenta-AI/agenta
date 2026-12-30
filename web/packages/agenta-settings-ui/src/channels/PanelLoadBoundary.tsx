import {Component, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import channelsPanelCatalog from "@agenta/i18n/catalogs/channels.panel"
import {ErrorBlock} from "@agenta/ui/composed"

const PanelLoadFailed = ({onRetry}: {onRetry: () => void}) => {
    const t = useT(channelsPanelCatalog)
    return <ErrorBlock title={t("channels.panel.viewLoadFailed")} onRetry={onRetry} />
}

/**
 * Catches a view whose code failed to load; Retry and reopening load it again. Children are a
 * render callback, so a retry renders the fresh lazy component, not the failed one.
 */
export class PanelLoadBoundary extends Component<{children: () => ReactNode}, {failed: boolean}> {
    state = {failed: false}

    static getDerivedStateFromError() {
        return {failed: true}
    }

    render() {
        if (!this.state.failed) return this.props.children()
        return <PanelLoadFailed onRetry={() => this.setState({failed: false})} />
    }
}
