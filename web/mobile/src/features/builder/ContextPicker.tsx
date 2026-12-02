import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import {IconTile, SkeletonRows} from "@agenta/ui/composed"
import {
    Command,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
    CommandSeparator,
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@agenta/ui/ui"
import {Asterisk} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import type {BuilderItemKind, BuilderListKind} from "./pageContext"
import {pickOptionsAtom, type PickOption} from "./pickOptions"
import {LIST_COPY} from "./subjectCopy"
import {subjectIcon} from "./subjectIcon"

/** The search popover behind a list page's context chip (ROW-03). */
export const ContextPicker = ({
    list,
    picked,
    trigger,
    onPick,
}: {
    list: BuilderListKind
    picked: boolean
    trigger: ReactNode
    onPick: (item: {kind: BuilderItemKind; id: string; name: string} | null) => void
}) => {
    const t = useT(builderAskCatalog)
    const [open, setOpen] = useState(false)
    const offered = useAtomValue(pickOptionsAtom)
    const pick = LIST_COPY[list].pick
    if (!pick) return <>{trigger}</>
    const Icon = subjectIcon(pick.item)
    const options: PickOption[] = offered?.options ?? []
    const choose = (item: PickOption | null) => {
        setOpen(false)
        onPick(item ? {kind: pick.item, ...item} : null)
    }

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>{trigger}</PopoverTrigger>
            <PopoverContent
                align="start"
                className="w-popover-md max-w-[calc(100vw-2rem)] p-0"
                data-testid="builder-context-picker"
            >
                <Command>
                    <CommandInput placeholder={t(pick.search)} aria-label={t(pick.search)} />
                    <CommandList>
                        {offered?.loading && options.length === 0 ? (
                            // The menu's own row height (STATE-02).
                            <div className="p-1">
                                <SkeletonRows
                                    count={3}
                                    className="gap-0"
                                    rowClassName="h-8 rounded-md"
                                />
                            </div>
                        ) : offered?.failed && options.length === 0 ? (
                            <p className="m-0 px-2 py-3 text-meta text-muted-foreground">
                                {t("builder.ask.listFailed")}
                            </p>
                        ) : (
                            <>
                                <CommandEmpty>
                                    {options.length
                                        ? t("builder.ask.noMatches")
                                        : t("builder.ask.noItems")}
                                </CommandEmpty>
                                <CommandGroup heading={t(pick.heading)}>
                                    {options.map((option) => (
                                        <CommandItem
                                            key={option.id}
                                            value={`${option.name}\u0000${option.id}`}
                                            onSelect={() => choose(option)}
                                        >
                                            <IconTile size={20}>
                                                <Icon aria-hidden />
                                            </IconTile>
                                            <span className="truncate">{option.name}</span>
                                        </CommandItem>
                                    ))}
                                </CommandGroup>
                            </>
                        )}
                        {picked ? (
                            <>
                                <CommandSeparator />
                                <CommandGroup>
                                    <CommandItem onSelect={() => choose(null)}>
                                        <Asterisk aria-hidden />
                                        {t("builder.ask.askAboutAll")}
                                    </CommandItem>
                                </CommandGroup>
                            </>
                        ) : null}
                    </CommandList>
                </Command>
            </PopoverContent>
        </Popover>
    )
}
