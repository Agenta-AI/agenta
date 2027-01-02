import {useRef} from "react"

import {ComposerChip} from "@agenta/chat/composer-chip"
import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import builderContextCatalog from "@agenta/i18n/catalogs/builder.context"
import {useIsTouch} from "@agenta/ui/hooks"
import {useIsPhone} from "@agenta/ui/phone"
import {LIFT} from "@agenta/ui/styles"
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
    const noHover = useIsTouch()
    const phone = useIsPhone()
    const touch = noHover || phone
    const composerRef = useRef<HTMLElement | null>(null)
    const markFor = (kind: BuilderSubject["kind"] | BuilderItemKind, id?: string) => {
        if (kind === "agent" && id) return <AgentChip workflowId={id} size={16} />
        const Icon = subjectIcon(kind)
        return <Icon aria-hidden size={12} className="text-muted-foreground" />
    }

    const pickCopy = isListSubject(subject) ? LIST_COPY[subject.kind].pick : undefined
    if (isListSubject(subject) && pickCopy) {
        const name = text(subject, part.page)
        const all = tAsk("builder.ask.askAboutAll")
        return (
            <span
                ref={(node) => {
                    composerRef.current = node?.closest<HTMLElement>(".ag-composer-shell") ?? null
                }}
                data-testid="builder-context-chip"
                className="flex min-w-0"
            >
                <ComposerChip
                    mark={
                        picked ? markFor(picked.item.kind, picked.item.id) : markFor(subject.kind)
                    }
                    name={name}
                    touch={touch}
                    menu={{
                        label: `${name}: ${tAsk(pickCopy.heading)}`,
                        wrap: (trigger) => (
                            <ContextPicker
                                list={subject.kind}
                                pickedId={picked?.item.id ?? null}
                                onPick={(item) => setPicked(item ? {kind: "pick", item} : null)}
                                trigger={trigger}
                                anchorRef={composerRef}
                            />
                        ),
                    }}
                    remove={
                        picked
                            ? {
                                  label: all,
                                  tip: all,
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
                <span className={LIFT.meta}>{t("builder.context.add")}</span>
            </button>
        )
    const label = text(subject, part.page)
    const remove = t("builder.context.remove")
    return (
        <span data-testid="builder-context-chip" className="flex min-w-0">
            <ComposerChip
                mark={markFor(subject.kind, "id" in subject ? subject.id : undefined)}
                name={label}
                touch={touch}
                remove={
                    part.page && part.page.kind !== "pick"
                        ? {label: remove, tip: remove, onRemove: part.remove}
                        : undefined
                }
            />
        </span>
    )
}
