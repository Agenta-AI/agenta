import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import phoneCatalog from "@agenta/i18n/catalogs/ui.phone"

import {BackLink} from "../../composed/controls/back-link"
import {cn} from "../../foundation/utils/cn"

export interface PhoneScreenHeaderProps {
    /** The title of the screen. Cut with an ellipsis when it is longer than the row. */
    title: ReactNode
    /**
     * Goes back one screen. Without it the header shows no back arrow (the root of a container
     * that has its own way out).
     */
    onBack?: () => void
    /** The screen the back arrow returns to, for a screen reader ("Back to Session"). */
    backTitle?: string
    /** The back arrow's accessible name when "Back to {backTitle}" does not read well. */
    backLabel?: string
    /** Controls at the right end of the row (the kit's compact icon buttons). */
    trailing?: ReactNode
    className?: string
}

/** The top bar of a full screen view on a phone: one 52px bar, the back arrow, the title, trailing controls. */
export const PhoneScreenHeader = ({
    title,
    onBack,
    backTitle,
    backLabel,
    trailing,
    className,
}: PhoneScreenHeaderProps) => {
    const t = useT(phoneCatalog)
    return (
        <div
            data-slot="phone-screen-header"
            data-testid="phone-screen-header"
            className={cn(
                "box-border flex h-13 min-w-0 shrink-0 items-center gap-1.5 border-0 border-b border-solid border-border-muted bg-background px-4",
                className,
            )}
        >
            {onBack ? (
                <BackLink
                    size="bar"
                    aria-label={
                        backLabel ??
                        (backTitle ? t("ui.phone.backTo", {title: backTitle}) : t("ui.phone.back"))
                    }
                    // A 40px target with its 16px arrow on the 16px line.
                    className="-ml-3 w-10 shrink-0 justify-center text-muted-foreground"
                    onClick={onBack}
                />
            ) : null}
            <h1
                data-slot="phone-screen-title"
                // A search field in the title takes the whole row.
                className="peer m-0 min-w-0 truncate text-label font-medium leading-5 text-foreground has-[input]:flex-1 has-[input]:overflow-visible"
            >
                {title}
            </h1>
            <div className="min-w-0 flex-1 peer-has-[input]:hidden" />
            {trailing ? <div className="flex shrink-0 items-center gap-3">{trailing}</div> : null}
        </div>
    )
}
