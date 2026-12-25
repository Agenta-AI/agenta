import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {BuilderIcon} from "@agenta/ui/agent-icon"
import {IconTile} from "@agenta/ui/composed"

import type {BuilderSubject} from "./pageContext"
import {SUBJECT_COPY} from "./subjectCopy"

/**
 * The top of a new builder chat: a 40 px neutral Mark, the question and what the builder can do
 * for this subject. No decorative illustration in the right pane (LOUD-01/02); the title is a
 * text style (TYPE-01).
 */
export const NewChatIntro = ({subject}: {subject: BuilderSubject; phone?: boolean}) => {
    const t = useT(builderPanelCatalog)
    const tAsk = useT(builderAskCatalog)
    const name = "name" in subject ? subject.name : ""
    const copy = subject.kind === "agent" ? null : SUBJECT_COPY[subject.kind]
    return (
        <div className="flex flex-col items-center text-center" data-testid="builder-new-chat">
            <IconTile size={40} tone="neutral" aria-hidden>
                <BuilderIcon />
            </IconTile>
            <h2 className="m-0 mt-3 text-body font-normal text-foreground">
                {copy ? tAsk(copy.question, {name}) : t("builder.panel.question", {agent: name})}
            </h2>
            <p className="m-0 mt-1 max-w-popover-md text-body-sm text-muted-foreground">
                {copy ? tAsk(copy.intro) : t("builder.panel.intro")}
            </p>
        </div>
    )
}
