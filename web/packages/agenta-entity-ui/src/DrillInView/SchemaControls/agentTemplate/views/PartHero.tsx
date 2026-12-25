import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import advancedViewCatalog from "@agenta/i18n/catalogs/entityUi.advancedView"
import {
    FieldSkeleton,
    IconTile,
    ItemHero,
    ItemHeroSkeleton,
    ListGroupSkeleton,
} from "@agenta/ui/composed"
import {PaneBody, useIsPanePhone} from "@agenta/ui/pane"
import {CubeIcon, HammerIcon, WrenchIcon} from "@phosphor-icons/react"

import type {AdvancedPartKey} from "../agentConfigScope"
import {ToolPermissionSkeleton} from "../ToolPermissionBody"

/** One icon per part: its row in the list and the Mark of its view. */
export const PART_ICON: Record<AdvancedPartKey, ReactNode> = {
    sandbox: <CubeIcon />,
    agentaTools: <WrenchIcon />,
    buildKit: <HammerIcon />,
}

/** The head of a part's view: its Mark, its name and what it is for. */
export const PartHero = ({part}: {part: AdvancedPartKey}) => {
    const t = useT(advancedViewCatalog)
    // A phone has the name in its bar.
    if (useIsPanePhone()) return null
    return (
        <ItemHero
            mark={<IconTile size={40}>{PART_ICON[part]}</IconTile>}
            title={t(`entityUi.advancedView.${part}`)}
            meta={t(`entityUi.advancedView.${part}Hint`)}
        />
    )
}

const Loading = ({hero = true, children}: {hero?: boolean; children: ReactNode}) => {
    const t = useT(advancedViewCatalog)
    const phone = useIsPanePhone()
    return (
        <PaneBody>
            <div
                role="status"
                aria-busy
                aria-label={t("entityUi.advancedView.loading")}
                className="flex min-w-0 flex-col gap-4"
            >
                {hero && !phone ? <ItemHeroSkeleton /> : null}
                {children}
            </div>
        </PaneBody>
    )
}

export const AdvancedSkeleton = () => (
    <Loading hero={false}>
        <ListGroupSkeleton rows={3} end />
    </Loading>
)

export const PartFieldSkeleton = () => (
    <Loading>
        <FieldSkeleton />
    </Loading>
)

export const PartToolsSkeleton = () => (
    <Loading>
        <ToolPermissionSkeleton ownTools />
    </Loading>
)
