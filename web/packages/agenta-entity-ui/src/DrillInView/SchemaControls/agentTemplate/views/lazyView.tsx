import {useContext, useMemo, type ComponentType, type ReactNode} from "react"

import {lazyPaneContent} from "@agenta/ui/pane"
import type {ViewProps} from "@agenta/ui/view-stack"

import {AgentEditorContext} from "../useAgentConfigWriter"

/**
 * Wraps every view body. When the host shows the view read only (a phone container and
 * `readOnlyOnPhone`), the body reads the agent through a read-only editor, so it shows its content
 * with no edit control and no Save; otherwise it passes the outer editor through unchanged.
 */
const ReadOnlyEditor = ({
    readOnly,
    revisionId,
    children,
}: {
    readOnly: boolean
    /** The view's own revision, for a host with no editor around its stack. */
    revisionId: string
    children: ReactNode
}) => {
    const editor = useContext(AgentEditorContext)
    const value = useMemo(() => {
        if (!readOnly) return editor
        if (editor) return {...editor, readOnly: true}
        return revisionId ? {revisionId, readOnly: true} : null
    }, [editor, readOnly, revisionId])
    return <AgentEditorContext.Provider value={value}>{children}</AgentEditorContext.Provider>
}

/** A view body in its own chunk, with its loading shape in its place, or an error with Try again. */
export const lazyView = <P, R = void>(
    load: () => Promise<{default: ComponentType<ViewProps<P, R>>}>,
    /** A function when a control of the loading shape already works. */
    loading: ReactNode | ((props: ViewProps<P, R>) => ReactNode) = null,
): ComponentType<ViewProps<P, R>> => {
    const Body = lazyPaneContent<ViewProps<P, R>>({
        load: () => load().then((module) => module.default),
        Loading: (props) => (typeof loading === "function" ? loading(props) : loading),
    })
    const LazyView = (props: ViewProps<P, R>) => (
        // One root in both modes, so a resize across the phone width keeps the body's draft.
        <ReadOnlyEditor
            readOnly={Boolean(props.readOnly)}
            revisionId={props.target?.kind === "agent_draft" ? props.target.revisionId : ""}
        >
            <Body {...props} />
        </ReadOnlyEditor>
    )
    return LazyView
}
