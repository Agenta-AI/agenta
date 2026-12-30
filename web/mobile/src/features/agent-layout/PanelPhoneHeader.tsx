import {useT} from "@agenta/i18n"
import agentLayoutPhoneCatalog from "@agenta/i18n/catalogs/agentLayout.phone"
import {PaneViewHeader} from "@agenta/ui/pane"

import {useAgentPanel} from "./agentPanelContext"

/** On a phone a content covers the session: this header returns to it. A pane has its bar. */
export const PanelPhoneHeader = ({title}: {title: string}) => {
    const t = useT(agentLayoutPhoneCatalog)
    const {phone, close} = useAgentPanel()
    if (!phone) return null
    const back = () => void close()
    return (
        <PaneViewHeader
            crumbs={[
                {
                    key: "session",
                    title: {kind: "text", text: t("agentLayout.phone.session")},
                    onSelect: back,
                },
                {key: "content", title: {kind: "text", text: title}},
            ]}
            onBack={back}
        />
    )
}
