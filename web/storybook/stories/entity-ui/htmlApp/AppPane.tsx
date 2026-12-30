import {useState, type ReactNode} from "react"

import {DriveBodyChromeProvider, PLAIN_CHROME} from "@agenta/entity-ui/drive"
import {PaneShell, PaneViewHeader, type PaneLayout} from "@agenta/ui/pane"

const DOCKED: PaneLayout = {kind: "docked", size: "regular"}

/** The Files pane around an app: the one header draws what the app publishes. */
export const AppPane = ({
    name,
    layout = DOCKED,
    className = "h-[440px] w-[400px]",
    children,
}: {
    /** The file's name in the header. */
    name: string
    layout?: PaneLayout
    className?: string
    children: ReactNode
}) => {
    const [chrome, setChrome] = useState(PLAIN_CHROME)
    return (
        <div
            data-testid="files-pane"
            className={`relative flex flex-col overflow-hidden rounded-lg border border-solid border-border ${className}`}
        >
            <PaneShell layout={layout}>
                <PaneViewHeader
                    crumbs={[{key: "file", title: {kind: "text", text: name}}]}
                    onBack={chrome.onBack ?? (() => undefined)}
                    actions={chrome.actions}
                    menu={chrome.menu}
                />
                <DriveBodyChromeProvider onChange={setChrome}>{children}</DriveBodyChromeProvider>
            </PaneShell>
        </div>
    )
}
