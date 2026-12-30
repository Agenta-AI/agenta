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
import {HammerIcon, WrenchIcon} from "@agenta/ui/icons"
import {PaneBody, useIsPanePhone} from "@agenta/ui/pane"
import {useViewTitle} from "@agenta/ui/view-stack"
import {CubeIcon} from "@phosphor-icons/react"

import type {AdvancedPartKey} from "../agentConfigScope"
import {OwnToolsSkeleton} from "../ToolPermissionBody"

/** One icon per part: its row in the list and the Mark of its view. */
export const PART_ICON: Record<AdvancedPartKey, ReactNode> = {
    sandbox: <CubeIcon />,
    agentaTools: <WrenchIcon />,
    buildKit: <HammerIcon />,
}

/** The head of a part's view: its Mark, its name and what it is for. */
export const PartHero = ({part}: {part: AdvancedPartKey}) => {
    const t = useT(advancedViewCatalog)
    const hint = t(`entityUi.advancedView.${part}Hint`)
    // A phone has the name in its bar.
    if (useIsPanePhone()) return <p className="m-0 text-meta text-muted-foreground">{hint}</p>
    return (
        <ItemHero
            mark={<IconTile size={40}>{PART_ICON[part]}</IconTile>}
            title={t(`entityUi.advancedView.${part}`)}
            meta={hint}
        />
    )
}

const Loading = ({
    part,
    hero = true,
    children,
}: {
    part: AdvancedPartKey | "advanced"
    hero?: boolean
    children: ReactNode
}) => {
    const t = useT(advancedViewCatalog)
    useViewTitle(t(`entityUi.advancedView.${part}`))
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
    <Loading part="advanced" hero={false}>
        <ListGroupSkeleton rows={3} end />
    </Loading>
)

export const SandboxSkeleton = () => (
    <Loading part="sandbox">
        <FieldSkeleton />
    </Loading>
)

export const PartToolsSkeleton = ({part}: {part: "agentaTools" | "buildKit"}) => (
    <Loading part={part}>
        <OwnToolsSkeleton />
    </Loading>
)
