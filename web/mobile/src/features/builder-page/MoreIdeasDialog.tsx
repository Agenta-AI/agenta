import {useMemo, useState} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {SearchInput, SimpleTooltip} from "@agenta/ui/composed"
import {Button, Dialog, DialogClose, DialogContent, DialogTitle} from "@agenta/ui/ui"
import {MagnifyingGlass, X} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import {IdeaCategoryMark} from "./IdeaCategoryMark"
import {CATEGORY_LABELS, filterIdeas, IDEA_CATEGORIES, IDEAS, type IdeaCategory} from "./ideas"
import {IdeasNoMatch} from "./states/IdeasNoMatch"

const CATEGORY_KEYS = ["all", ...IDEA_CATEGORIES] as const

/**
 * "More ideas" (B02): the categories in a tinted rail, a search field and the ready prompts as
 * cards. A pick puts the prompt in the composer and closes the dialog; nothing is sent.
 */
export const MoreIdeasDialog = ({
    open,
    onOpenChange,
    onPick,
    container,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    onPick: (prompt: string) => void
    /** The page beside the sidebar: the dialog and its mask cover it, not the whole window. */
    container: HTMLElement | null
}) => {
    const t = useT(builderPageCatalog, commonCatalog)
    const [category, setCategory] = useState<IdeaCategory | "all">("all")
    const [search, setSearch] = useState("")
    const ideas = useMemo(
        () =>
            filterIdeas(
                IDEAS.map((entry) => ({
                    key: entry.title,
                    category: entry.category,
                    title: t(entry.title),
                    line: t(entry.line),
                    prompt: t(entry.prompt),
                })),
                category,
                search,
            ),
        [category, search, t],
    )
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                data-testid="builder-ideas"
                container={container}
                showCloseButton={false}
                // A flat 25 % dim with no blur (B02).
                overlayClassName="bg-overlay supports-[backdrop-filter]:backdrop-blur-none"
                // The dialog box takes the focus on open, not the search, so no focus ring shows.
                onOpenAutoFocus={(event) => {
                    event.preventDefault()
                    ;(event.currentTarget as HTMLElement | null)?.focus()
                }}
                // Centred in the page; a phone keeps the kit's bottom dock (COMPACT-04).
                className="flex h-[min(80svh,560px)] max-w-content-md flex-col gap-0 overflow-hidden p-0 shadow-modal sm:h-[min(540px,100%)] sm:max-w-content-md sm:flex-row sm:rounded-xl"
            >
                {/* The rail is set off by tone, not a border; a phone shows it as a row that scrolls. */}
                <div className="flex shrink-0 flex-col gap-3 bg-muted p-3 sm:w-52">
                    <DialogTitle className="m-0 px-2 pt-1 text-title max-sm:pr-10">
                        {t("builder.page.moreIdeas")}
                    </DialogTitle>
                    <div
                        role="tablist"
                        aria-orientation="vertical"
                        className="flex gap-0.5 sm:flex-col max-sm:overflow-x-auto max-sm:[scrollbar-width:none]"
                    >
                        {CATEGORY_KEYS.map((key) => (
                            <button
                                key={key}
                                type="button"
                                role="tab"
                                aria-selected={category === key}
                                onClick={() => setCategory(key)}
                                className={cn(
                                    "focus-ring flex h-8 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-md border-0 px-2 text-left text-label [font-family:inherit]",
                                    category === key
                                        ? "bg-selected text-foreground"
                                        : "bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                                )}
                            >
                                <IdeaCategoryMark category={key} size={20} />
                                <span className="truncate">{t(CATEGORY_LABELS[key])}</span>
                            </button>
                        ))}
                    </div>
                </div>
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <div className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-3">
                        <SearchInput
                            aria-label={t("builder.page.searchIdeas")}
                            placeholder={t("builder.page.searchIdeas")}
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                            prefix={
                                <MagnifyingGlass
                                    aria-hidden
                                    size={14}
                                    className="text-muted-foreground"
                                />
                            }
                            size="sm"
                            className="flex-1 gap-2 px-2"
                        />
                        <DialogClose asChild>
                            <Button
                                variant="ghost"
                                size="icon-compact"
                                aria-label={t("common.close")}
                                className="shrink-0 max-sm:absolute max-sm:right-3 max-sm:top-3"
                            >
                                <X aria-hidden />
                            </Button>
                        </DialogClose>
                    </div>
                    <div
                        role="tabpanel"
                        className="@container/ideas min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-1"
                    >
                        {ideas.length === 0 ? (
                            <IdeasNoMatch />
                        ) : (
                            <div className="grid grid-cols-1 content-start gap-2 @md/ideas:grid-cols-2">
                                {ideas.map((entry) => (
                                    <SimpleTooltip key={entry.key} title={entry.prompt}>
                                        <button
                                            type="button"
                                            data-testid="builder-idea"
                                            onClick={() => onPick(entry.prompt)}
                                            className="focus-ring flex h-full cursor-pointer items-start gap-3 rounded-lg border-0 bg-secondary p-3 text-left [font-family:inherit] hover:bg-accent"
                                        >
                                            <IdeaCategoryMark category={entry.category} size={32} />
                                            <span className="flex min-w-0 flex-col gap-0.5">
                                                <span className="text-label text-foreground">
                                                    {entry.title}
                                                </span>
                                                <span className="text-meta text-muted-foreground">
                                                    {entry.line}
                                                </span>
                                            </span>
                                        </button>
                                    </SimpleTooltip>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
}
