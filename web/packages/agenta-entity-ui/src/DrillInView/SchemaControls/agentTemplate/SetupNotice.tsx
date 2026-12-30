/**
 * The top of an item view that needs setup: what is missing, what the agent does until then, and
 * who can fix it when the viewer cannot. The view's own controls below it are the fix.
 */
import {useT} from "@agenta/i18n"
import needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"
import {Banner, type BannerAction} from "@agenta/ui/composed"

export interface SetupNoticeProps {
    title: string
    body: string
    /** From `needsSetupAskText`: shown only to a viewer who cannot fix it. */
    ask?: string | null
    /** The one button that fixes it, when no other control in the view does. */
    action?: BannerAction
}

export function SetupNotice({title, body, ask, action}: SetupNoticeProps) {
    return (
        <Banner tone="warning" actions={action && [action]}>
            <span className="block font-medium">{title}</span>
            <span className="block break-words">{body}</span>
            {ask ? <span className="mt-1 block font-medium">{ask}</span> : null}
        </Banner>
    )
}

/** Stands in for the tool permissions while there is no account or server to run the tools. */
export function PermissionsLater({name}: {name: string}) {
    const t = useT(needsSetupCatalog)
    return (
        <div className="flex flex-col gap-1">
            <span className="text-label font-medium text-foreground">
                {t("entityUi.needsSetup.permissionsLater")}
            </span>
            <span className="text-meta text-muted-foreground">
                {t("entityUi.needsSetup.permissionsLaterNote", {name})}
            </span>
        </div>
    )
}
