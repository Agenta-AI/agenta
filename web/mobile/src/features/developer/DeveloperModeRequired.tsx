import {useT} from "@agenta/i18n"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import {classicModeEnabledAtom} from "@agenta/shared/state"
import {Button} from "@agenta/ui/ui"
import {useSetAtom} from "jotai"

import {PageTitle} from "@/components/PageTitle"

/**
 * Shown in place of a developer page while Developer Mode is off, so an old link or a bookmark
 * says what it needs instead of "not found". Turning it on keeps the user on the same page.
 */
export const DeveloperModeRequired = () => {
    const t = useT(navigationCatalog)
    const setDeveloperMode = useSetAtom(classicModeEnabledAtom)

    return (
        <>
            <PageTitle title={t("navigation.chrome.developerModeRequired")} />
            <div
                data-testid="developer-mode-required"
                className="flex min-h-[60dvh] flex-col items-center justify-center gap-3 px-6 text-center"
            >
                <h1 className="text-lg font-semibold text-foreground">
                    {t("navigation.chrome.developerModeRequired")}
                </h1>
                <p className="max-w-[440px] text-sm text-muted-foreground">
                    {t("navigation.chrome.developerModeRequiredDescription")}
                </p>
                <Button className="mt-2" onClick={() => setDeveloperMode(true)}>
                    {t("navigation.chrome.turnOnDeveloperMode")}
                </Button>
            </div>
        </>
    )
}
