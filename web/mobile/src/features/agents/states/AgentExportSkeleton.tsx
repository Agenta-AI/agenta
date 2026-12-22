import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {SkeletonBlock} from "@agenta/ui/ui"

/** The Export agent modal while its preview loads: the details grid, then two part lists. */
export const AgentExportSkeleton = () => {
    const t = useT(agentsExport)
    return (
        <div className="flex flex-col gap-5" data-testid="export-skeleton" aria-busy>
            <span role="status" className="sr-only">
                {t("agents.export.loading")}
            </span>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {[0, 1, 2].map((i) => (
                    <div key={i} className="flex flex-col gap-1">
                        <SkeletonBlock className="h-4 w-16" />
                        <SkeletonBlock className="h-8 w-full" />
                    </div>
                ))}
                <div className="flex flex-col gap-1 sm:col-span-2">
                    <SkeletonBlock className="h-4 w-24" />
                    <SkeletonBlock className="h-14 w-full" />
                </div>
            </div>
            {[0, 1].map((i) => (
                <div key={i} className="flex flex-col gap-2">
                    <SkeletonBlock className="h-4 w-28" />
                    <SkeletonBlock className="h-5 w-3/4" />
                    <SkeletonBlock className="h-5 w-2/3" />
                </div>
            ))}
        </div>
    )
}
