import type {ComponentProps, ReactElement, ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {CaretLeftIcon} from "@agenta/ui/icons"
import {Sheet, SheetContent, SheetTitle, SheetTrigger} from "@agenta/ui/ui"

import {SidebarIconButton} from "./SidebarIconButton"

/** A phone's bottom sheet: a handle, a heading and what scrolls under it, at most 70% high. */
export const BottomSheet = ({
    id,
    open,
    onOpenChange,
    title,
    titleNote,
    onBack,
    trigger,
    onOpenAutoFocus,
    onCloseAutoFocus,
    children,
}: {
    id?: string
    open: boolean
    onOpenChange: (open: boolean) => void
    title: string
    /** Beside the heading. */
    titleNote?: ReactNode
    /** The content replaced another: the heading takes the way back. */
    onBack?: () => void
    trigger?: ReactElement
    children: ReactNode
} & Pick<ComponentProps<typeof SheetContent>, "onOpenAutoFocus" | "onCloseAutoFocus">) => {
    const t = useT(commonCatalog)
    // Radix names the sheet itself for a trigger.
    const own = id ? {id} : undefined
    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            {trigger ? <SheetTrigger asChild>{trigger}</SheetTrigger> : null}
            <SheetContent
                side="bottom"
                {...own}
                aria-describedby={undefined}
                onOpenAutoFocus={onOpenAutoFocus}
                onCloseAutoFocus={onCloseAutoFocus}
                overlayClassName="z-50"
                className="ag-sb-sheet max-h-[70dvh] rounded-t-xl border-0 bg-popover"
            >
                <span
                    aria-hidden
                    className="absolute left-1/2 top-2 h-1 w-8 -translate-x-1/2 rounded-round bg-border"
                />
                <div className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-6">
                    {onBack ? (
                        <SidebarIconButton
                            label={t("common.back")}
                            onClick={onBack}
                            className="-mx-1"
                        >
                            <CaretLeftIcon />
                        </SidebarIconButton>
                    ) : null}
                    <SheetTitle className="ag-sb-sheet-title min-w-0 truncate text-subtitle">
                        {title}
                    </SheetTitle>
                    {titleNote}
                </div>
                <div className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-[calc(8px+env(safe-area-inset-bottom))]">
                    {children}
                </div>
            </SheetContent>
        </Sheet>
    )
}
