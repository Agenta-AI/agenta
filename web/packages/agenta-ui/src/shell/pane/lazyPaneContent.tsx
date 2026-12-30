import {Component, useEffect, useState, type ComponentType, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"

import {ErrorBlock} from "../../composed/feedback/error-block"

interface BoundaryProps {
    title: string
    onRetry?: () => void
    children: ReactNode
}

/** Catches a render error of one pane content, so the bar and the other tabs still work. */
class PaneErrorBoundary extends Component<BoundaryProps, {failed: boolean}> {
    state = {failed: false}

    static getDerivedStateFromError() {
        return {failed: true}
    }

    render() {
        if (!this.state.failed) return this.props.children
        return (
            <ErrorBlock
                title={this.props.title}
                onRetry={() => {
                    this.props.onRetry?.()
                    this.setState({failed: false})
                }}
            />
        )
    }
}

export interface LazyPaneContentOptions<P> {
    load: () => Promise<ComponentType<P>>
    /** The loading shape, with the content's own props. It names itself for screen readers. */
    Loading: ComponentType<P>
    /** "Could not load Configuration". A hook, so the text follows the language. */
    useFailedTitle?: () => string
    /** Stays around the error: the way back of a content that draws its own header. */
    FailedFrame?: ComponentType<P & {children: ReactNode}>
}

const useViewFailedTitle = () => useT(paneCatalog)("ui.pane.couldNotLoad")

/** A pane content in its own chunk: its skeleton, then the content, or an error that loads it again. */
export const lazyPaneContent = <P extends object>({
    load,
    Loading,
    useFailedTitle = useViewFailedTitle,
    FailedFrame,
}: LazyPaneContentOptions<P>): ComponentType<P> => {
    let loaded: ComponentType<P> | null = null
    return function LazyPaneContent(props: P) {
        const title = useFailedTitle()
        const [state, setState] = useState<"loading" | "failed" | "ready">(
            loaded ? "ready" : "loading",
        )
        useEffect(() => {
            if (state !== "loading") return
            let live = true
            load().then(
                (component) => {
                    loaded = component
                    if (live) setState("ready")
                },
                () => {
                    if (live) setState("failed")
                },
            )
            return () => {
                live = false
            }
        }, [state])
        if (state === "failed") {
            const error = <ErrorBlock title={title} onRetry={() => setState("loading")} />
            return FailedFrame ? <FailedFrame {...props}>{error}</FailedFrame> : error
        }
        const Content = loaded
        if (state === "loading" || !Content) return <Loading {...props} />
        return (
            <PaneErrorBoundary title={title}>
                <Content {...props} />
            </PaneErrorBoundary>
        )
    }
}
