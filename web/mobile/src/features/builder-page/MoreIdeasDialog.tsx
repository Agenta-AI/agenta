import {useMemo, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {EmptyBlock, SearchInput, SimpleTooltip} from "@agenta/ui/composed"
import {useScrollFadeEdges} from "@agenta/ui/hooks"
import {usePaneSheet} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"
import {Button, cn, Dialog, DialogClose, DialogContent, DialogTitle} from "@agenta/ui/ui"
import {MagnifyingGlass, X} from "@phosphor-icons/react"

import {CATEGORY_LABELS, filterIdeas, IDEA_CATEGORIES, IDEAS, type IdeaCategory} from "./ideas"

const CATEGORY_KEYS = ["all", ...IDEA_CATEGORIES] as const

/**
 * "More ideas" (B02): a search field, one row of category chips and the ready prompts as cards. A pick puts the prompt in the composer and closes the dialog; nothing is sent.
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
    const phone = useIsPhone()
    const {handle, className, ...sheet} = usePaneSheet({
        phone,
        open,
        onClose: () => onOpenChange(false),
    })
    const field = useRef<HTMLInputElement>(null)
    const chips = useRef<HTMLDivElement>(null)
    useScrollFadeEdges(chips, {enabled: open, axis: "x"})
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
                {...sheet}
                data-testid="builder-ideas"
                container={container}
                showCloseButton={false}
                // A flat 25 % dim with no blur (B02).
                overlayClassName="bg-overlay supports-[backdrop-filter]:backdrop-blur-none"
                onOpenAutoFocus={(event) => {
                    // A phone's keyboard would cover the ideas.
                    if (phone) return
                    event.preventDefault()
                    field.current?.focus()
                }}
                className={cn(
                    "flex h-[min(80svh,560px)] max-w-content-sm flex-col gap-3 overflow-hidden p-4 shadow-modal sm:h-[min(440px,100%)]",
                    className,
                    phone && "pb-[calc(16px+env(safe-area-inset-bottom,0px))] pt-7",
                )}
            >
                {handle}
                <div className="flex shrink-0 items-center gap-2">
                    <DialogTitle className="m-0 min-w-0 flex-1 text-title">
                        {t("builder.page.moreIdeas")}
                    </DialogTitle>
                    <DialogClose asChild>
                        <Button variant="ghost" size="icon-compact" aria-label={t("common.close")}>
                            <X aria-hidden />
                        </Button>
                    </DialogClose>
                </div>
                <SearchInput
                    ref={field}
                    aria-label={t("builder.page.searchIdeas")}
                    placeholder={t("builder.page.searchIdeas")}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="shrink-0 max-sm:h-11"
                />
                <div
                    ref={chips}
                    role="tablist"
                    className="ag-scroll-fade-x -m-1 flex shrink-0 gap-1 overflow-x-auto p-1 [scrollbar-width:none] max-sm:flex-wrap max-sm:gap-2 [&::-webkit-scrollbar]:hidden"
                >
                    {CATEGORY_KEYS.map((key) => (
                        <Button
                            key={key}
                            role="tab"
                            variant="secondary"
                            size="sm"
                            aria-selected={category === key}
                            onClick={() => setCategory(key)}
                            className={cn("shrink-0 max-sm:h-9", category === key && "bg-selected")}
                        >
                            {t(CATEGORY_LABELS[key])}
                        </Button>
                    ))}
                </div>
                <div
                    role="tabpanel"
                    className="@container/ideas -mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto px-1 py-1"
                >
                    {ideas.length === 0 ? (
                        <div className="m-auto">
                            <EmptyBlock
                                icon={<MagnifyingGlass aria-hidden />}
                                title={t("builder.page.noIdeaMatches", {query: search.trim()})}
                                description={t("builder.page.tryAnotherWord")}
                                action={{clearSearch: () => setSearch("")}}
                            />
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 content-start gap-2 @md/ideas:grid-cols-2">
                            {ideas.map((entry) => (
                                <SimpleTooltip key={entry.key} title={entry.prompt}>
                                    <button
                                        type="button"
                                        data-testid="builder-idea"
                                        onClick={() => onPick(entry.prompt)}
                                        className="focus-ring flex h-full min-h-11 cursor-pointer flex-col gap-0.5 rounded-lg border border-solid border-border-muted bg-transparent px-3 py-2.5 text-left [font-family:inherit] hover:bg-accent"
                                    >
                                        <span className="text-label font-medium text-foreground">
                                            {entry.title}
                                        </span>
                                        <span className="text-meta text-muted-foreground">
                                            {entry.line}
                                        </span>
                                    </button>
                                </SimpleTooltip>
                            ))}
                        </div>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    )
}
