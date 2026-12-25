/** The loading shape of the integration and MCP server views. */
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {FieldSkeleton, ItemHeroSkeleton} from "@agenta/ui/composed"
import {PaneBody, useIsPanePhone} from "@agenta/ui/pane"

import {ToolPermissionSkeleton} from "../ToolPermissionBody"

export function ToolPermissionsViewSkeleton({
    meta = false,
    account = "none",
}: {
    /** The line under the name. */
    meta?: boolean
    account?: "none" | "switch" | "switch-and-select" | "select"
}) {
    const t = useT(commonCatalog)
    const phone = useIsPanePhone()
    return (
        <PaneBody>
            <div
                role="status"
                aria-busy
                aria-label={t("common.loading")}
                className="flex min-w-0 flex-col gap-4"
            >
                {phone ? null : <ItemHeroSkeleton meta={meta} />}
                {account === "switch" || account === "switch-and-select" ? (
                    <FieldSkeleton control="scope" />
                ) : null}
                {account === "select" || account === "switch-and-select" ? <FieldSkeleton /> : null}
                <ToolPermissionSkeleton />
            </div>
        </PaneBody>
    )
}
