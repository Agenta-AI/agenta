import {useId, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import {isWalletsEnabled} from "@agenta/shared/api"
import {SimpleTooltip} from "@agenta/ui/composed"
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@agenta/ui/ui"
import {ChatsIcon, CoinsIcon} from "@phosphor-icons/react"
import {useAtom} from "jotai"

import {SIDEBAR_FEATURES} from "../sidebar/sidebarFeatures"
import {useMainPages} from "../sidebar/useMainPages"
import {useSidebarReset} from "../sidebar/useSidebarReset"

import {arrangePages, pageLayoutAtom, setPageShown} from "./pageLayout"
import {
    editSidebarOpenAtom,
    hiddenSidebarSectionsAtom,
    setSidebarSectionShown,
    type SidebarSectionKey,
} from "./sidebarSections"

/** One line of the dialog: a checkbox, the sidebar's own icon and label. */
const ToggleRow = ({
    icon,
    label,
    checked,
    disabledReason,
    onChange,
}: {
    icon: ReactNode
    label: ReactNode
    checked: boolean
    /** Set, the row cannot change and says why on hover. */
    disabledReason?: string
    onChange: (checked: boolean) => void
}) => {
    const id = useId()
    const reasonId = useId()
    const row = (
        <label
            htmlFor={id}
            className="flex h-row-dense cursor-pointer items-center gap-2 rounded-md px-2 text-body text-foreground hover:bg-accent has-[:disabled]:cursor-default has-[:disabled]:hover:bg-transparent"
        >
            <Checkbox
                id={id}
                checked={checked}
                disabled={Boolean(disabledReason)}
                aria-describedby={disabledReason ? reasonId : undefined}
                onCheckedChange={(next) => onChange(next === true)}
            />
            <span className="flex shrink-0 items-center text-muted-foreground">{icon}</span>
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {disabledReason ? (
                <span id={reasonId} className="sr-only">
                    {disabledReason}
                </span>
            ) : null}
        </label>
    )
    return disabledReason ? (
        <SimpleTooltip title={disabledReason} side="left">
            {row}
        </SimpleTooltip>
    ) : (
        row
    )
}

/** A captioned group of rows; the caption sits on the rows' icon line. */
const Group = ({title, children}: {title: string; children: ReactNode}) => (
    <section className="flex flex-col gap-0.5">
        <h3 className="m-0 px-2 pb-1 text-meta font-medium text-muted-foreground">{title}</h3>
        {children}
    </section>
)

/** Edit sidebar: pages (the rest stay in More), the Sessions list and the credits meter. */
export const EditSidebarDialog = ({projectURL}: {projectURL: string}) => {
    const t = useT(navigationCatalog)
    const [open, setOpen] = useAtom(editSidebarOpenAtom)
    const [saved, setSaved] = useAtom(pageLayoutAtom)
    const [hiddenSections, setHiddenSections] = useAtom(hiddenSidebarSectionsAtom)
    const {pages, defaultHidden, developerKeys} = useMainPages(projectURL)
    const onReset = useSidebarReset()

    const keys = pages.map((page) => page.key)
    const layout = arrangePages(keys, defaultHidden, saved)
    const lastVisible = layout.visible.length === 1 ? layout.visible[0] : null
    const togglePage = (key: string, shown: boolean) =>
        setSaved(setPageShown(keys, defaultHidden, saved, key, shown))
    const toggleSection = (key: SidebarSectionKey, shown: boolean) =>
        setHiddenSections(setSidebarSectionShown(hiddenSections, key, shown))

    const pageRow = (page: (typeof pages)[number]) => {
        // A group shows and hides with its pages, which More lists one by one: name them here.
        const children = page.children ?? []
        return (
            <div key={page.key} className="flex flex-col">
                <ToggleRow
                    icon={page.icon}
                    label={page.title}
                    checked={layout.visible.includes(page.key)}
                    disabledReason={
                        page.key === lastVisible ? t("navigation.editSidebar.keepOne") : undefined
                    }
                    onChange={(shown) => togglePage(page.key, shown)}
                />
                {children.length ? (
                    // pl-14: the text line of the row above (padding, checkbox, icon and gaps).
                    <ul className="m-0 flex list-none flex-col gap-0.5 p-0 pb-1 pl-14 text-meta text-muted-foreground">
                        {children.map((child) => (
                            <li key={child.key} className="truncate">
                                {child.title}
                            </li>
                        ))}
                    </ul>
                ) : null}
            </div>
        )
    }
    const productPages = pages.filter((page) => !developerKeys.has(page.key))
    const developerPages = pages.filter((page) => developerKeys.has(page.key))

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("navigation.editSidebar.title")}</DialogTitle>
                    <DialogDescription>{t("navigation.editSidebar.description")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    <Group title={t("navigation.editSidebar.pages")}>
                        {productPages.map(pageRow)}
                    </Group>
                    {developerPages.length ? (
                        <Group title={t("navigation.editSidebar.developer")}>
                            {developerPages.map(pageRow)}
                        </Group>
                    ) : null}
                    <Group title={t("navigation.editSidebar.sections")}>
                        {SIDEBAR_FEATURES.sessions ? (
                            <ToggleRow
                                icon={<ChatsIcon size={16} />}
                                label={t("navigation.editSidebar.sessions")}
                                checked={!hiddenSections.includes("sessions")}
                                onChange={(shown) => toggleSection("sessions", shown)}
                            />
                        ) : null}
                        {SIDEBAR_FEATURES.credits && isWalletsEnabled() ? (
                            <ToggleRow
                                icon={<CoinsIcon size={16} />}
                                label={t("navigation.editSidebar.credits")}
                                checked={!hiddenSections.includes("credits")}
                                onChange={(shown) => toggleSection("credits", shown)}
                            />
                        ) : null}
                    </Group>
                </div>
                <DialogFooter className="sm:justify-between">
                    <Button
                        variant="ghost"
                        onClick={() => {
                            onReset()
                            // The message with Undo stands under this window.
                            setOpen(false)
                        }}
                    >
                        {t("navigation.arrange.reset")}
                    </Button>
                    <Button onClick={() => setOpen(false)}>
                        {t("navigation.editSidebar.done")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
