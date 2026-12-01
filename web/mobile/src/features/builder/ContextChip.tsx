import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import builderContextCatalog from "@agenta/i18n/catalogs/builder.context"
import {SimpleTooltip} from "@agenta/ui/composed"
import {CaretDown, Plus, X} from "@phosphor-icons/react"
import {useAtom} from "jotai"

import {cn} from "@/lib/utils"

import {chipClass, useContextText} from "./chipText"
import {ContextPicker} from "./ContextPicker"
import {pickedPagePartAtom, type BuilderSubject} from "./pageContext"
import {usePagePart} from "./pagePart"
import {isListSubject, LIST_COPY} from "./subjectCopy"
import {subjectIcon} from "./subjectIcon"

const removeClass =
    "focus-ring flex shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-muted-foreground outline-none hover:bg-accent hover:text-foreground"

/**
 * The context chip of the builder composer: what the next message carries. It reads the page
 * itself (design D13): no prop brings the page or its session id into the builder, so a move on
 * the page renders only this chip. On a list page the chip opens a picker of one item. On a phone
 * (M04) the chip is 30 px and its x keeps a 44 px hit area.
 */
export const ContextChip = ({
    projectId,
    subject,
    phone = false,
}: {
    projectId: string
    subject: BuilderSubject
    phone?: boolean
}) => {
    const t = useT(builderContextCatalog)
    const tAsk = useT(builderAskCatalog)
    const text = useContextText()
    const part = usePagePart(projectId)
    const [picked, setPicked] = useAtom(pickedPagePartAtom)
    const phoneClass = phone && "h-[30px] text-label"
    const remove = (label: string, onClick: () => void) => (
        <SimpleTooltip title={label}>
            <button
                type="button"
                aria-label={label}
                onClick={onClick}
                className={cn(
                    removeClass,
                    phone
                        ? // Above the editor that follows, so the whole 44 px area answers.
                          "relative z-10 size-[26px] after:absolute after:-inset-[9px] after:content-['']"
                        : "size-[18px]",
                )}
            >
                <X aria-hidden size={12} />
            </button>
        </SimpleTooltip>
    )

    if (isListSubject(subject) && LIST_COPY[subject.kind].pick) {
        const Icon = subjectIcon(picked ? picked.item.kind : subject.kind)
        return (
            <span
                data-testid="builder-context-chip"
                className={cn(chipClass, "self-start p-0", phoneClass)}
            >
                <ContextPicker
                    list={subject.kind}
                    picked={Boolean(picked)}
                    onPick={(item) => setPicked(item ? {kind: "pick", item} : null)}
                    trigger={
                        <button
                            type="button"
                            className={cn(
                                "focus-ring flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-[6px] border-0 bg-transparent px-2 text-inherit outline-none hover:text-foreground",
                                picked && "pr-1",
                            )}
                        >
                            <Icon aria-hidden size={12} className="shrink-0" />
                            <span className="truncate">{text(subject, part.page)}</span>
                            <CaretDown aria-hidden size={12} className="ag-caret shrink-0" />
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
                    "cursor-pointer self-start border-0 hover:text-foreground",
                    phone &&
                        "relative h-[30px] text-label after:absolute after:-inset-y-[7px] after:inset-x-0 after:content-['']",
                )}
            >
                <Plus aria-hidden size={12} />
                {t("builder.context.add")}
            </button>
        )
    const Icon = subjectIcon(subject.kind)
    const label = text(subject, part.page)
    return (
        <span
            data-testid="builder-context-chip"
            className={cn(chipClass, "self-start pr-1", phoneClass)}
            title={`${t("builder.context.title")}: ${label}`}
        >
            <Icon aria-hidden size={12} className="shrink-0" />
            <span className="truncate">{label}</span>
            {part.page && part.page.kind !== "pick"
                ? remove(t("builder.context.remove"), part.remove)
                : null}
        </span>
    )
}
