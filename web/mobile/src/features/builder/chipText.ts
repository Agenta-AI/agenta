import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import builderContextCatalog from "@agenta/i18n/catalogs/builder.context"

import type {BuilderSubject, PagePart} from "./pageContext"
import {isListSubject, LIST_COPY} from "./subjectCopy"

/** Classes of the composer's context chip (S07): 24 px, radius 6, 12 / 20 text, a fill and no border. */
export const chipClass =
    "inline-flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-[6px] bg-secondary px-2 text-meta leading-5 text-muted-foreground"

/** What follows the agent name on the chip, or null when the page part names nothing more. */
export const usePageLabel = () => {
    const t = useT(builderContextCatalog)
    return (page: PagePart | undefined | null): string | null => {
        if (!page) return null
        if (page.kind === "session") return page.session.name ?? null
        if (page.kind === "pick") return page.item.name
        return page.item?.name ?? t("builder.context.configuration")
    }
}

/** The chip text: "Support triage · Charged twice for March", or the agent name alone. */
export const chipText = (agentName: string, detail: string | null) =>
    detail ? `${agentName} · ${detail}` : agentName

/**
 * The chip and divider text of a subject and its page part: a picked item names itself; a list
 * reads "All skills"; an agent, skill or automation reads its name, then the page part.
 */
export const useContextText = () => {
    const t = useT(builderAskCatalog)
    const label = usePageLabel()
    return (subject: BuilderSubject, page: PagePart | undefined | null): string => {
        if (page?.kind === "pick") return page.item.name
        const base = isListSubject(subject) ? t(LIST_COPY[subject.kind].all) : subject.name
        return chipText(base, label(page))
    }
}
