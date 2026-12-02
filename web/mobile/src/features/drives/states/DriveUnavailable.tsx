import {useT} from "@agenta/i18n"
import drivesPageCatalog from "@agenta/i18n/catalogs/drives.page"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import {Button, Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle} from "@agenta/ui/ui"
import {HardDrive} from "@phosphor-icons/react"
import Link from "next/link"

/** No active drive has the slug, or the member may not open it; offers the way to the list. */
export const DriveUnavailable = ({drivesHref}: {drivesHref: string}) => {
    const t = useT(drivesPageCatalog, navigationCatalog)
    return (
        <Empty className="flex-1 py-10">
            <EmptyHeader>
                <EmptyMedia variant="icon">
                    <HardDrive />
                </EmptyMedia>
                <EmptyTitle>{t("drives.page.unavailable")}</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
                <Button size="sm" variant="outline" asChild>
                    <Link href={drivesHref}>{t("navigation.settings.drives")}</Link>
                </Button>
            </EmptyContent>
        </Empty>
    )
}
