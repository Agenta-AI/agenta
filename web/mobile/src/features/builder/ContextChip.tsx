import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import builderContextCatalog from "@agenta/i18n/catalogs/builder.context"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {Plus, X} from "@phosphor-icons/react"
import {useAtom} from "jotai"

import {cn} from "@/lib/utils"

import {chipClass, useContextText} from "./chipText"
import {ContextPicker} from "./ContextPicker"
import {pickedPagePartAtom, type BuilderSubject} from "./pageContext"
import {usePagePart} from "./pagePart"
import {isListSubject, LIST_COPY} from "./subjectCopy"
import {subjectIcon} from "./subjectIcon"

/**
 * The context chip of the builder composer: what the next message carries. It reads the page
 * itself (design D13): no prop brings the page or its session id into the builder, so a move on
 * the page renders only this chip. On a list page the chip opens a picker of one item. The chip
 * and its x keep the kit sizes on every window (SIZE-02).
 */
export const ContextChip = ({projectId, subject}: {projectId: string; subject: BuilderSubject}) => {
    const t = useT(builderContextCatalog)
    const tAsk = useT(builderAskCatalog)
    const text = useContextText()
    const part = usePagePart(projectId)
    const [picked, setPicked] = useAtom(pickedPagePartAtom)
    const remove = (label: string, onClick: () => void) => (
        <SimpleTooltip title={label}>
            <Button
                variant="ghost"
                size="icon-xs"
                aria-label={label}
                onClick={onClick}
                className="-my-1 text-muted-foreground hover:text-foreground"
            >
                <X aria-hidden />
            </Button>
        </SimpleTooltip>
    )

    if (isListSubject(subject) && LIST_COPY[subject.kind].pick) {
        const Icon = subjectIcon(picked ? picked.item.kind : subject.kind)
        return (
            <span data-testid="builder-context-chip" className={cn(chipClass, "self-start p-0")}>
                <ContextPicker
                    list={subject.kind}
                    picked={Boolean(picked)}
                    onPick={(item) => setPicked(item ? {kind: "pick", item} : null)}
                    trigger={
                        <button
                            type="button"
                            className={cn(
                                "focus-ring flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm border-0 bg-transparent px-2 text-inherit outline-none hover:text-foreground",
                                picked && "pr-1",
                            )}
                        >
                            <Icon aria-hidden size={12} className="shrink-0" />
                            <span className="truncate">{text(subject, part.page)}</span>
                        </button>
                    }
                />
                {picked ? (
                    <span className="flex pr-1">
                        {remove(tAsk("builder.ask.askAboutAll"), () => setPicked(null))}
                    </span>
                ) : null}
            </span>
        )
    }

    if (part.removed)
        return (
            <button
                type="button"
                data-testid="builder-context-add"
                onClick={part.restore}
                className={cn(
                    chipClass,
                    "focus-ring cursor-pointer self-start border-0 hover:text-foreground",
                )}
            >
                <Plus aria-hidden size={12} />
                {t("builder.context.add")}
            </button>
        )
    const Icon = subjectIcon(subject.kind)
    const label = text(subject, part.page)
    return (
        <span data-testid="builder-context-chip" className={cn(chipClass, "self-start pr-1")}>
            <Icon aria-hidden size={12} className="shrink-0" />
            <SimpleTooltip title={`${t("builder.context.title")}: ${label}`}>
                <span className="truncate">{label}</span>
            </SimpleTooltip>
            {part.page && part.page.kind !== "pick"
                ? remove(t("builder.context.remove"), part.remove)
                : null}
        </span>
    )
}
