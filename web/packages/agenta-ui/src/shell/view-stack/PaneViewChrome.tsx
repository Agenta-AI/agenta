import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import viewStackCatalog from "@agenta/i18n/catalogs/ui.viewStack"
import {XIcon} from "@phosphor-icons/react"

import {LoadingButton} from "../../composed/controls/loading-button"
import {Button} from "../../primitives/button"
import {
    PaneFooter,
    PaneFooterSlotContext,
    PaneViewHeader,
    useIsPanePhone,
    type PaneAction,
    type PaneCrumb,
} from "../pane"

import type {ViewHeader} from "./context"
import type {ViewDef, ViewForm} from "./types"

/** What the foot of a view draws. */
export type ViewFooter =
    | {kind: "none"}
    /** An "immediate" view: only the action it puts there itself. */
    | {kind: "start-only"}
    /** Cancel and Save. The form is null until the view reports it. */
    | {kind: "form"; form: ViewForm | null}

/** The only place that decides on a footer. */
export const viewFooter = (
    view: Pick<ViewDef<unknown>, "apply" | "actionRow">,
    form: ViewForm | null,
    readOnly: boolean,
): ViewFooter => {
    if (readOnly || view.actionRow === false || form?.actionRow === false) return {kind: "none"}
    return view.apply === "immediate" ? {kind: "start-only"} : {kind: "form", form}
}

/** Off until the view reports its form, and while it is clean or blocked. */
const saveIsOff = (form: ViewForm | null) =>
    !form || form.blocked !== null || (!form.dirty && !form.saveWhenClean)

export interface PaneViewChromeProps {
    /** Null: no header, for a view that is the root of its tab. */
    crumbs: readonly PaneCrumb[] | null
    header: ViewHeader | null
    /** Absent: nothing is above this view (the first view of a dialog). */
    onBack?: () => void
    /** The × of a host that has its own way out. */
    onClose?: () => void
    footer: ViewFooter
    saving: boolean
    footerStartRef: (element: HTMLElement | null) => void
    onCancel: () => void
    onSave: () => void
    children: ReactNode
}

/** Internal: the header and the footer around the open views, in every host. */
export function PaneViewChrome({
    crumbs,
    header,
    onBack,
    onClose,
    footer,
    saving,
    footerStartRef,
    onCancel,
    onSave,
    children,
}: PaneViewChromeProps) {
    const t = useT(viewStackCatalog, commonCatalog)
    const [slot, setSlot] = useState<HTMLElement | null>(null)
    // Why the primary is off: its tooltip. A wait is no fault: a line.
    const phone = useIsPanePhone()
    const reason = (footer.kind === "form" && footer.form?.blocked) || undefined
    // A phone sheet with Cancel has its way out.
    const close: PaneAction[] =
        onClose && !(phone && footer.kind === "form")
            ? [
                  {
                      key: "close",
                      label: t("common.close"),
                      icon: <XIcon aria-hidden />,
                      display: "icon",
                      onSelect: onClose,
                  },
              ]
            : []
    const start = <span ref={footerStartRef} data-footer-start="" className="contents" />
    return (
        <div data-slot="pane-view" className="flex h-full min-h-0 min-w-0 flex-col">
            {crumbs ? (
                <PaneViewHeader
                    crumbs={crumbs}
                    onBack={onBack}
                    actions={[...(header?.actions ?? []), ...close]}
                    menu={header?.menu}
                    menuDisabledReason={header?.menuDisabledReason}
                />
            ) : null}
            <PaneFooterSlotContext.Provider value={slot}>
                <div className="flex min-h-0 flex-1 flex-col">{children}</div>
            </PaneFooterSlotContext.Provider>
            <div ref={setSlot} className="contents" />
            {footer.kind === "none" ? null : (
                <PaneFooterSlotContext.Provider value={undefined}>
                    {footer.kind === "start-only" ? (
                        // It saves as it goes: a footer only while the view puts an action in it.
                        <div className="contents has-[[data-footer-start]:empty]:hidden">
                            <PaneFooter start={start} />
                        </div>
                    ) : (
                        <PaneFooter start={start} hint={footer.form?.busy ? reason : undefined}>
                            <Button variant="ghost" disabled={saving} onClick={onCancel}>
                                {t("ui.viewStack.cancel")}
                            </Button>
                            <LoadingButton
                                loading={saving || footer.form?.busy}
                                disabled={!reason && saveIsOff(footer.form)}
                                disabledReason={footer.form?.busy ? undefined : reason}
                                onClick={onSave}
                            >
                                {footer.form?.saveLabel ?? t("ui.viewStack.save")}
                            </LoadingButton>
                        </PaneFooter>
                    )}
                </PaneFooterSlotContext.Provider>
            )}
        </div>
    )
}
