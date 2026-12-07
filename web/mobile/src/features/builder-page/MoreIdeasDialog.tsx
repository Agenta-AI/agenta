import {useMemo, useState} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {SearchInput, SimpleTooltip} from "@agenta/ui/composed"
import {
    Button,
    Dialog,
    DialogClose,
    DialogContent,
    DialogTitle,
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
} from "@agenta/ui/ui"
import {MagnifyingGlass, X} from "@phosphor-icons/react"

import {CATEGORY_LABELS, filterIdeas, IDEA_CATEGORIES, IDEAS, type IdeaCategory} from "./ideas"
import {IdeasNoMatch} from "./states/IdeasNoMatch"

const CATEGORY_KEYS = ["all", ...IDEA_CATEGORIES] as const

/**
 * "More ideas" (B02): a search field, the categories and the ready prompts as cards. A pick puts
 * the prompt in the composer and closes the dialog; nothing is sent.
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
                // 60 px from the top of the page (the positioner pads 16 px); a phone keeps the
                // kit's bottom dock (COMPACT-04).
                className="flex h-[min(80svh,560px)] max-w-content-md flex-col gap-0 overflow-hidden p-0 shadow-modal sm:mt-11 sm:h-[min(460px,calc(100%-44px))] sm:max-w-content-md sm:self-start sm:rounded-xl"
            >
                <div className="flex shrink-0 items-center gap-2 border-0 border-b border-solid border-border-muted px-4 py-3">
                    <DialogTitle className="m-0 flex-1 text-title">
                        {t("builder.page.moreIdeas")}
                    </DialogTitle>
                    <SearchInput
                        aria-label={t("builder.page.searchIdeas")}
                        placeholder={t("builder.page.searchIdeas")}
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        // B02: a tertiary glyph 8 px in, 8 px before the text. The prefix is the
                        // default glyph; passing it is how its color is set.
                        prefix={
                            <MagnifyingGlass
                                aria-hidden
                                size={14}
                                className="text-muted-foreground"
                            />
                        }
                        size="sm"
                        className="w-60 gap-2 border-border-muted px-2 max-sm:w-40"
                    />
                    <DialogClose asChild>
                        <Button
                            variant="ghost"
                            size="icon-compact"
                            aria-label={t("common.close")}
                            className="shrink-0"
                        >
                            <X aria-hidden />
                        </Button>
                    </DialogClose>
                </div>
                <Tabs
                    value={category}
                    onValueChange={(value) => setCategory(value as IdeaCategory | "all")}
                    className="flex min-h-0 flex-1 flex-col gap-0"
                >
                    <div className="shrink-0 border-0 border-b border-solid border-border-muted px-1.5">
                        <TabsList className="max-w-full overflow-x-auto [scrollbar-width:none]">
                            {CATEGORY_KEYS.map((key) => (
                                <TabsTrigger key={key} value={key} className="flex-none">
                                    {t(CATEGORY_LABELS[key])}
                                </TabsTrigger>
                            ))}
                        </TabsList>
                    </div>
                    <TabsContent
                        value={category}
                        className="@container/ideas min-h-0 overflow-y-auto p-3"
                    >
                        {ideas.length === 0 ? (
                            <IdeasNoMatch />
                        ) : (
                            <div className="grid grid-cols-1 content-start gap-2 @min-popover-lg/ideas:grid-cols-2 @min-content-sm/ideas:grid-cols-3">
                                {ideas.map((entry) => (
                                    <SimpleTooltip key={entry.key} title={entry.prompt}>
                                        <button
                                            type="button"
                                            data-testid="builder-idea"
                                            onClick={() => onPick(entry.prompt)}
                                            className="focus-ring flex cursor-pointer flex-col gap-1 rounded-lg border border-solid border-border-muted bg-background px-3 py-2 text-left [font-family:inherit] hover:bg-accent"
                                        >
                                            <span className="text-meta text-muted-foreground">
                                                {t(CATEGORY_LABELS[entry.category])}
                                            </span>
                                            <span className="text-label text-foreground">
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
                    </TabsContent>
                </Tabs>
            </DialogContent>
        </Dialog>
    )
}
