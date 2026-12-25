import {ComposerChip} from "@agenta/chat/composer-chip"
import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import builderContextCatalog from "@agenta/i18n/catalogs/builder.context"
import {useIsTouch} from "@agenta/ui/hooks"
import {Plus} from "@phosphor-icons/react"
import {useAtom} from "jotai"

import {cn} from "@/lib/utils"

import {chipClass, useContextText} from "./chipText"
import {ContextPicker} from "./ContextPicker"
import {pickedPagePartAtom, type BuilderItemKind, type BuilderSubject} from "./pageContext"
import {usePagePart} from "./pagePart"
import {isListSubject, LIST_COPY} from "./subjectCopy"
import {subjectIcon} from "./subjectIcon"

/** What the next Builder message carries; it reads the page itself (D13), so moves render only it. */
export const ContextChip = ({projectId, subject}: {projectId: string; subject: BuilderSubject}) => {
    const t = useT(builderContextCatalog)
    const tAsk = useT(builderAskCatalog)
    const text = useContextText()
    const part = usePagePart(projectId)
    const [picked, setPicked] = useAtom(pickedPagePartAtom)
    const touch = useIsTouch()
    const markFor = (kind: BuilderSubject["kind"] | BuilderItemKind, id?: string) => {
        if (kind === "agent" && id) return <AgentChip workflowId={id} size={16} />
        const Icon = subjectIcon(kind)
        return (
            <span className="flex size-4 items-center justify-center text-muted-foreground">
                <Icon aria-hidden size={12} />
            </span>
        )
    }

    if (isListSubject(subject) && LIST_COPY[subject.kind].pick) {
        const name = text(subject, part.page)
        return (
            <span data-testid="builder-context-chip" className="flex min-w-0">
                <ComposerChip
                    mark={
                        picked ? markFor(picked.item.kind, picked.item.id) : markFor(subject.kind)
                    }
                    name={name}
                    touch={touch}
                    menu={{
                        label: `${t("builder.context.title")}: ${name}`,
                        wrap: (trigger) => (
                            <ContextPicker
                                list={subject.kind}
                                pickedId={picked?.item.id ?? null}
                                onPick={(item) => setPicked(item ? {kind: "pick", item} : null)}
                                trigger={trigger}
                            />
                        ),
                    }}
                    remove={
                        picked
                            ? {
                                  label: tAsk("builder.ask.askAboutAll"),
                                  onRemove: () => setPicked(null),
                              }
                            : undefined
                    }
                />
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
    const label = text(subject, part.page)
    return (
        <span data-testid="builder-context-chip" className="flex min-w-0">
            <ComposerChip
                mark={markFor(subject.kind, "id" in subject ? subject.id : undefined)}
                name={label}
                nameTip={`${t("builder.context.title")}: ${label}`}
                touch={touch}
                remove={
                    part.page && part.page.kind !== "pick"
                        ? {label: t("builder.context.remove"), onRemove: part.remove}
                        : undefined
                }
            />
        </span>
    )
}
