import {useMemo} from "react"

import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import type {HoverMenuItem} from "@agenta/ui/composed"
import {ArrowSquareOut, ArrowsLeftRight} from "@phosphor-icons/react"
import Router from "next/router"

import {openInNewTab} from "./swapToAgent"

/** The Full screen icon's menu over a Builder chat: its own page, here or in a new tab. */
export const useBuilderSplitMenu = (href: string | null): readonly HoverMenuItem[] | undefined => {
    const t = useT(builderPanelCatalog)
    return useMemo(
        () =>
            href
                ? [
                      {
                          key: "swap",
                          icon: <ArrowsLeftRight aria-hidden />,
                          label: t("builder.panel.swapWithChat"),
                          onSelect: () => void Router.push(href),
                      },
                      {
                          key: "new-tab",
                          icon: <ArrowSquareOut aria-hidden />,
                          label: t("builder.panel.openBuilderInNewTab"),
                          onSelect: () => openInNewTab(href),
                      },
                  ]
                : undefined,
        [href, t],
    )
}
