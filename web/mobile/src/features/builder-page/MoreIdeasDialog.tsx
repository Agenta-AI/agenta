import {useMemo, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {EmptyBlock, SearchInput, SimpleTooltip} from "@agenta/ui/composed"
import {useScrollFadeEdges} from "@agenta/ui/hooks"
import {MagnifyingGlassIcon as MagnifyingGlass} from "@agenta/ui/icons"
import {usePaneSheet} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"
import {cn, Dialog, DialogContent, DialogTitle} from "@agenta/ui/ui"

import {ActionChip} from "./ActionChipRow"
import {CATEGORY_LABELS, filterIdeas, IDEA_CATEGORIES, IDEAS} from "./ideas"

const CATEGORY_KEYS = ["all", ...IDEA_CATEGORIES] as const
type Category = (typeof CATEGORY_KEYS)[number]

/** One line that scrolls under a fade; on a phone the chips fill each line and wrap. */
const CategoryChips = ({
    value,
    onChange,
}: {
    value: Category
    onChange: (category: Category) => void
}) => {
    const t = useT(builderPageCatalog)
    // Its own component: the dialog mounts it, and the fade reads the mounted row.
    const row = useRef<HTMLDivElement>(null)
    useScrollFadeEdges(row, {axis: "x"})
    return (
        <div
            ref={row}
            role="tablist"
            className="ag-scroll-fade-x -m-1 flex shrink-0 gap-1 overflow-x-auto p-1 [scrollbar-width:none] max-sm:flex-wrap max-sm:gap-2 [&::-webkit-scrollbar]:hidden"
        >
            {CATEGORY_KEYS.map((key) => (
                <ActionChip
                    key={key}
                    role="tab"
                    aria-selected={value === key}
                    onClick={() => onChange(key)}
                    className={cn(
                        "max-sm:h-9 max-sm:grow max-sm:px-3.5 max-sm:text-label",
                        value === key && "bg-selected",
                    )}
                >
                    {t(CATEGORY_LABELS[key])}
                </ActionChip>
            ))}
        </div>
    )
}

/**
 * "More ideas" (B02): a search field, the category chips and the ready prompts, as cards or as plain
 * rows on a phone. A pick puts the prompt in the composer and closes the dialog; nothing is sent.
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
    const t = useT(builderPageCatalog)
    const [category, setCategory] = useState<Category>("all")
    const [search, setSearch] = useState("")
    const phone = useIsPhone()
    const {handle, className, ...sheet} = usePaneSheet({
        phone,
        open,
        onClose: () => onOpenChange(false),
    })
    const field = useRef<HTMLInputElement>(null)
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
                    // Three rows of cards, also with no result.
                    "flex h-[min(80svh,492px)] max-w-150 flex-col gap-4 overflow-hidden p-5 shadow-modal sm:h-[min(374px,100%)] sm:gap-2",
                    className,
                    phone && "pb-[calc(20px+env(safe-area-inset-bottom,0px))] pt-7",
                )}
            >
                {handle}
                <DialogTitle className="m-0 shrink-0 text-title">
                    {t("builder.page.moreIdeas")}
                </DialogTitle>
                <SearchInput
                    ref={field}
                    aria-label={t("builder.page.searchIdeas")}
                    placeholder={t("builder.page.searchIdeas")}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="shrink-0 max-sm:h-11"
                />
                <CategoryChips value={category} onChange={setCategory} />
                <div
                    role="tabpanel"
                    className="@container/ideas -m-1 flex min-h-0 flex-1 flex-col overflow-y-auto p-1"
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
                        <div className="grid grid-cols-1 content-start sm:gap-2 @md/ideas:grid-cols-2">
                            {ideas.map((entry) => (
                                <SimpleTooltip key={entry.key} title={entry.prompt}>
                                    <button
                                        type="button"
                                        data-testid="builder-idea"
                                        onClick={() => onPick(entry.prompt)}
                                        className="focus-ring flex h-full min-h-11 cursor-pointer flex-col rounded-md border-0 bg-transparent px-0 py-1.75 text-left [font-family:inherit] sm:px-3 sm:py-2.5 sm:shadow-[0_0_0_var(--border-w-thin)_var(--border)] sm:hover:bg-accent"
                                    >
                                        <span className="text-body leading-5 text-foreground sm:text-label sm:font-medium sm:leading-5">
                                            {entry.title}
                                        </span>
                                        <span className="text-meta font-normal text-muted-foreground">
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
