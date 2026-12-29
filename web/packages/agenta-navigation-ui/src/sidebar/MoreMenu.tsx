import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarArrange, SidebarPage} from "@agenta/navigation/sidebar"
import {PushPinIcon} from "@agenta/ui/icons"
import {ArrowCounterClockwiseIcon, SlidersHorizontalIcon} from "@phosphor-icons/react"

import {dragAttributes, PAGES_ZONE} from "./drag"
import {MenuItem, MenuNote, MenuScroll, MenuSeparator} from "./menuParts"
import {SidebarIconButton} from "./SidebarIconButton"
import {MenuPanel, useSidebarMenu} from "./SidebarMenu"

/** A group's pages stand in the list one by one; `owner` is what a pin brings back. */
const flatten = (pages: readonly SidebarPage[]) =>
    pages.flatMap((page) =>
        page.children
            ? page.children.map((child) => ({page: child, owner: page.key}))
            : [{page, owner: page.key}],
    )

export const MoreMenu = ({
    pages,
    visible,
    arrange,
    selectedKey,
    canPin,
}: {
    pages: readonly SidebarPage[]
    visible: readonly SidebarPage[]
    arrange?: SidebarArrange
    selectedKey?: string
    canPin: boolean
}) => {
    const t = useT(sidebarCatalog)
    const {close} = useSidebarMenu()
    /** A page a short window moved here is in the list already. */
    const isHidden = (key: string) => arrange?.hidden.some((page) => page.key === key)
    const pin = (key: string) => {
        close()
        arrange?.onArrange(
            [...visible.map((page) => page.key), key],
            arrange.hidden.map((page) => page.key).filter((hidden) => hidden !== key),
        )
    }
    return (
        <MenuPanel label={t("sidebar.morePages")}>
            {pages.length ? (
                <MenuScroll>
                    {flatten(pages).map(({page, owner}) => (
                        <div
                            key={page.key}
                            {...(canPin && arrange?.movable
                                ? dragAttributes({zone: PAGES_ZONE, id: owner, kind: "hidden"})
                                : undefined)}
                            className={canPin && isHidden(owner) ? "ag-sb-beside" : undefined}
                        >
                            <MenuItem
                                icon={page.icon}
                                label={page.title}
                                link={page.link}
                                prefetch={page.prefetch}
                                current={page.key === selectedKey}
                                onSelect={page.onClick}
                            />
                            {canPin && isHidden(owner) ? (
                                <span className="absolute inset-y-0 right-1 z-[2] flex items-center">
                                    <SidebarIconButton
                                        label={t("sidebar.pinPage", {title: page.title})}
                                        onClick={() => pin(owner)}
                                    >
                                        <PushPinIcon />
                                    </SidebarIconButton>
                                </span>
                            ) : null}
                        </div>
                    ))}
                </MenuScroll>
            ) : (
                <MenuNote>{t("sidebar.noHiddenPages")}</MenuNote>
            )}
            {arrange ? (
                <>
                    <MenuSeparator />
                    <MenuItem
                        icon={<SlidersHorizontalIcon size={16} />}
                        label={t("sidebar.editSidebar")}
                        onSelect={arrange.onEdit}
                    />
                    <MenuItem
                        icon={<ArrowCounterClockwiseIcon size={16} />}
                        label={t("sidebar.resetPages")}
                        disabled={arrange.pristine}
                        onSelect={arrange.onReset}
                    />
                </>
            ) : null}
        </MenuPanel>
    )
}
