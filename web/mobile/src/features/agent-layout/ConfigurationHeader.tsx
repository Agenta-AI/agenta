import type {PhoneSection} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import agentLayoutPanelCatalog from "@agenta/i18n/catalogs/agentLayout.panel"
import agentLayoutPhoneCatalog from "@agenta/i18n/catalogs/agentLayout.phone"
import {BuilderIcon} from "@agenta/ui/agent-icon"
import {PaneSegments, PaneViewHeader} from "@agenta/ui/pane"

import {useAgentPanel} from "./agentPanelContext"
import type {ConfigTab} from "./agentPanelState"

/** The id of the body that the segments control. */
export const CONFIG_BODY_ID = "agent-config-body"

const TABS: readonly ConfigTab[] = ["agent", "automations", "channels", "access"]

// Channels is a page of its own on a phone (the agent sidebar opens it).
const PHONE_TABS = TABS.filter((tab) => tab !== "channels")

/**
 * The head of the Configuration root: its segments, and on a phone the way back to the session
 * over them. Light, so the content's loading state draws it too.
 */
export const ConfigurationHeader = ({
    configTab,
    onSelectTab,
    phoneSection = null,
    onCloseSection,
}: {
    configTab: ConfigTab
    onSelectTab: (tab: ConfigTab) => void
    /** On a phone, the section shown as its own screen. */
    phoneSection?: PhoneSection | null
    onCloseSection?: () => void
}) => {
    const t = useT(agentLayoutPanelCatalog, agentLayoutHeaderCatalog, agentLayoutPhoneCatalog)
    const panel = useAgentPanel()
    const configuration = t("agentLayout.header.configuration")
    if (panel.phone && phoneSection)
        return (
            <PaneViewHeader
                crumbs={[
                    {
                        key: "root",
                        title: {kind: "text", text: configuration},
                        onSelect: () => onCloseSection?.(),
                    },
                    {key: "section", title: {kind: "text", text: phoneSection.title}},
                ]}
                onBack={() => onCloseSection?.()}
            />
        )
    return (
        <>
            {panel.phone ? (
                <PaneViewHeader
                    crumbs={[
                        {
                            key: "session",
                            title: {kind: "text", text: t("agentLayout.phone.session")},
                            onSelect: () => void panel.close(),
                        },
                        {
                            key: "root",
                            title: {kind: "text", text: configuration, hidden: true},
                        },
                    ]}
                    onBack={() => void panel.close()}
                    actions={
                        panel.available.builder
                            ? [
                                  {
                                      key: "builder",
                                      label: t("agentLayout.header.builder"),
                                      icon: <BuilderIcon />,
                                      display: "icon",
                                      onSelect: () => void panel.toggle("builder"),
                                  },
                              ]
                            : undefined
                    }
                />
            ) : null}
            <PaneSegments
                label={configuration}
                panelId={CONFIG_BODY_ID}
                segments={(panel.phone ? PHONE_TABS : TABS).map((id) => ({
                    id,
                    label: t(`agentLayout.panel.${id}`),
                }))}
                value={configTab}
                onChange={onSelectTab}
            />
        </>
    )
}
