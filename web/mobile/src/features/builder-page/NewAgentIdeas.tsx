import {useMemo} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {Button} from "@agenta/ui/ui"

import {storedPersonaCategory} from "../onboarding/onboardingPersona"

import type {PageKey} from "./ideas"

// The kit's small outline button, muted until hovered, as the quick actions.
const buttonClass = "shrink-0 text-muted-foreground hover:text-foreground"

const ENGINEERING_IDEAS: readonly PageKey[] = [
    "builder.page.ideaReviewPullRequests",
    "builder.page.ideaTriageCiFailures",
    "builder.page.ideaReleaseNotes",
]

/** The first three onboarding starters. */
const STARTER_IDEAS: readonly PageKey[] = [
    "builder.page.ideaSummarizeEmail",
    "builder.page.ideaWeeklyUpdate",
    "builder.page.ideaPlanWeek",
]

/** The ideas for the onboarding answer of this user: Engineering has its own, any other the starters. */
export const newAgentIdeas = (personaCategory: string | null): readonly PageKey[] =>
    personaCategory === "Engineering" ? ENGINEERING_IDEAS : STARTER_IDEAS

/**
 * The ideas of a new builder chat for a new agent (design D11), in place of the quick actions
 * about existing agents: three ideas from the onboarding answer, then "More ideas". An idea fills
 * the composer and is not sent.
 */
export const NewAgentIdeas = ({
    userId,
    onFill,
    onMoreIdeas,
}: {
    userId: string
    onFill: (text: string) => void
    onMoreIdeas: () => void
}) => {
    const t = useT(builderPageCatalog)
    const ideas = useMemo(() => newAgentIdeas(storedPersonaCategory(userId)), [userId])
    return (
        <div
            // The same row as the quick actions: one row that scrolls sideways in a narrow chat column.
            className="flex flex-wrap justify-center gap-1.5 @max-content-sm/builder-chat:flex-nowrap @max-content-sm/builder-chat:justify-start @max-content-sm/builder-chat:overflow-x-auto @max-content-sm/builder-chat:[scrollbar-width:none]"
            data-testid="builder-page-new-agent-ideas"
        >
            {ideas.map((idea) => (
                <Button
                    key={idea}
                    variant="outline"
                    size="sm"
                    className={buttonClass}
                    onClick={() => onFill(t(idea))}
                >
                    {t(idea)}
                </Button>
            ))}
            <Button variant="outline" size="sm" className={buttonClass} onClick={onMoreIdeas}>
                {t("builder.page.moreIdeas")}
            </Button>
        </div>
    )
}
