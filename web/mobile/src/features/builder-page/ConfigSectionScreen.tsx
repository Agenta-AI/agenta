import type {ReactNode} from "react"

import type {PhoneSection} from "@agenta/entity-ui/drill-in"
import {PaneInnerView} from "@agenta/ui/pane"

/** The configuration in a pane; on a phone a section it opened is a screen with a way back. */
export const ConfigSectionScreen = ({
    section,
    rootTitle,
    onBack,
    children,
}: {
    section: PhoneSection | null
    rootTitle: string
    onBack: () => void
    children: ReactNode
}) =>
    section ? (
        <PaneInnerView
            crumbs={[
                {key: "root", title: {kind: "text", text: rootTitle}, onSelect: onBack},
                {key: section.key, title: {kind: "text", text: section.title}},
            ]}
            onBack={onBack}
        >
            {children}
        </PaneInnerView>
    ) : (
        children
    )
