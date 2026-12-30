import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"

import type {BuilderSubject} from "./pageContext"
import {SUBJECT_COPY} from "./subjectCopy"

/** The top of a new builder chat: the question, and what the builder can do for this subject. */
export const NewChatIntro = ({subject}: {subject: BuilderSubject}) => {
    const t = useT(builderPanelCatalog)
    const tAsk = useT(builderAskCatalog)
    const name = "name" in subject ? subject.name : ""
    const copy = subject.kind === "agent" ? null : SUBJECT_COPY[subject.kind]
    return (
        <div className="flex flex-col items-center text-center" data-testid="builder-new-chat">
            <h2 className="m-0 text-body font-medium leading-5 text-foreground">
                {copy
                    ? tAsk(copy.question, {name})
                    : t("builder.panel.question", {
                          agent: name || t("builder.panel.thisAgent"),
                      })}
            </h2>
            <p className="m-0 mt-1 max-w-popover-md text-body-sm text-muted-foreground">
                {copy ? tAsk(copy.intro) : t("builder.panel.intro")}
            </p>
        </div>
    )
}
