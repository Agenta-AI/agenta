import {useMemo} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"

import {storedPersonaCategory} from "../onboarding/onboardingPersona"

import {ActionChip, ActionChipRow} from "./ActionChipRow"
import type {PageKey} from "./ideas"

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
        <ActionChipRow long onMoreIdeas={onMoreIdeas} data-testid="builder-page-new-agent-ideas">
            {ideas.map((idea) => (
                <ActionChip key={idea} onClick={() => onFill(t(idea))}>
                    {t(idea)}
                </ActionChip>
            ))}
        </ActionChipRow>
    )
}
