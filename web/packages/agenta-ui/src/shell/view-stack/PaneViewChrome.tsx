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
    type PaneAction,
    type PaneCrumb,
} from "../pane"

import type {ViewHeader} from "./context"
import type {ViewApply, ViewForm} from "./types"

export interface PaneViewChromeProps {
    crumbs: readonly PaneCrumb[]
    header: ViewHeader | null
    /** Absent: nothing is above this view (the first view of a dialog). */
    onBack?: () => void
    /** The × of a host that has its own way out. */
    onClose?: () => void
    apply: ViewApply
    /** The view is read only, or it has its own primary action. */
    hideFooter: boolean
    form: ViewForm | null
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
    apply,
    hideFooter,
    form,
    saving,
    footerStartRef,
    onCancel,
    onSave,
    children,
}: PaneViewChromeProps) {
    const t = useT(viewStackCatalog, commonCatalog)
    const [slot, setSlot] = useState<HTMLElement | null>(null)
    const close: PaneAction[] = onClose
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
    // Off until the view reports its form, and while it is clean or invalid.
    const off = !form || !form.valid || (!form.dirty && !form.saveWhenClean)
    return (
        <div data-slot="pane-view" className="flex h-full min-h-0 min-w-0 flex-col">
            <PaneViewHeader
                crumbs={crumbs}
                onBack={onBack}
                actions={[...(header?.actions ?? []), ...close]}
                menu={header?.menu}
            />
            <PaneFooterSlotContext.Provider value={slot}>
                <div className="flex min-h-0 flex-1 flex-col">{children}</div>
            </PaneFooterSlotContext.Provider>
            <div ref={setSlot} className="contents" />
            {hideFooter ? null : (
                <PaneFooterSlotContext.Provider value={undefined}>
                    {apply === "immediate" ? (
                        // It saves as it goes: a footer only while the view puts an action in it.
                        <div className="contents has-[[data-footer-start]:empty]:hidden">
                            <PaneFooter start={start} />
                        </div>
                    ) : (
                        <PaneFooter
                            start={start}
                            hint={form && !form.valid ? form.invalidReason : undefined}
                        >
                            <Button
                                variant="ghost"
                                size="compact"
                                disabled={saving}
                                onClick={onCancel}
                            >
                                {t("ui.viewStack.cancel")}
                            </Button>
                            <LoadingButton
                                size="compact"
                                loading={saving}
                                disabled={off}
                                onClick={onSave}
                            >
                                {form?.saveLabel ?? t("ui.viewStack.save")}
                            </LoadingButton>
                        </PaneFooter>
                    )}
                </PaneFooterSlotContext.Provider>
            )}
        </div>
    )
}
