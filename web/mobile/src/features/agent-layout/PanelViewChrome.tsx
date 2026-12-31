import {createContext, useContext} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {cn} from "@agenta/ui/styles"
import {
    PaneHeader,
    PhoneViewHeader,
    ViewFormActions,
    type ViewChromeProps,
} from "@agenta/ui/view-stack"

/** What the container around the views offers their chrome. */
export interface PanelChromeControls {
    phone: boolean
    /** The container can fill the page; without it there is no full-page toggle. */
    expand?: {full: boolean; setFull: (full: boolean) => void}
    /** Closes the container; without it the header has no Close. */
    onClose?: () => void
    /** A page body, not a pane: the header is a plain crumb line with no rule under it. */
    page?: boolean
}

export const PanelChromeContext = createContext<PanelChromeControls>({phone: false})

const noExpand = () => undefined

/** Chrome around an open view; the container sets its controls through `PanelChromeContext`. */
export const PanelViewChrome = ({
    crumbs,
    apply,
    hideActionRow,
    showBack,
    form,
    footerStartRef,
    headerEndRef,
    onBack,
    onCancel,
    onSave,
    children,
}: ViewChromeProps) => {
    const t = useT(commonCatalog)
    const {phone, expand, onClose, page} = useContext(PanelChromeContext)
    const setFull = expand?.setFull ?? noExpand
    // A step inside the view goes back to the step before; else up to the view it opened from.
    const parent = crumbs.length > 1 ? crumbs[crumbs.length - 2] : null
    const back = showBack
        ? {title: crumbs[crumbs.length - 1]?.title ?? t("common.back"), onSelect: onBack}
        : parent?.onSelect
          ? {title: parent.title, onSelect: parent.onSelect}
          : null

    return (
        <div data-pane="" className="flex h-full min-h-0 min-w-0 flex-col">
            {phone ? (
                <PhoneViewHeader crumbs={crumbs} onBack={onBack} form={form} />
            ) : (
                <PaneHeader
                    back={back ? {title: back.title, onBack: back.onSelect} : null}
                    title={showBack ? undefined : crumbs[crumbs.length - 1]?.title || undefined}
                    // The top view's tools share the path's line: one bar per view.
                    actions={
                        <div
                            ref={headerEndRef}
                            data-header-tools=""
                            className="flex min-w-0 flex-[999_1_0%] items-center justify-end gap-1 empty:hidden"
                        />
                    }
                    onWiden={
                        expand
                            ? {wide: expand.full, onToggle: () => setFull(!expand.full)}
                            : undefined
                    }
                    onClose={onClose}
                    className={page ? "h-8 border-b-0" : undefined}
                />
            )}
            {/* Edge to edge: each view pads itself. */}
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
            {hideActionRow ? null : (
                <div
                    className={cn(
                        "shrink-0 px-4",
                        // A filled band in a pane, a hairline on a phone, bare buttons on a page.
                        phone
                            ? "border-0 border-t border-solid border-border-muted pb-6 pt-3"
                            : page
                              ? "pb-6 pt-4"
                              : "bg-muted py-2.5",
                        // An instant view with nothing in its start shows no footer at all.
                        apply === "immediate" && "[&:has([data-footer-start]:empty)]:hidden",
                    )}
                >
                    <ViewFormActions
                        phone={phone}
                        apply={apply}
                        form={form}
                        onBack={onBack}
                        onCancel={onCancel}
                        onSave={onSave}
                        startRef={footerStartRef}
                    />
                </div>
            )}
        </div>
    )
}
