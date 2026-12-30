import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"

import {usePassesFocusOut} from "../../foundation/hooks/usePassesFocusOut"

import {Banner} from "./banner"

export interface LoadErrorBannerProps {
    /** What failed: "Could not load skills." */
    text: string
    onRetry: () => void
    /** The retry runs: the line stays and its button is busy. */
    retrying?: boolean
    /** "warning": the rest of the view still works. */
    tone?: "destructive" | "warning"
}

/** One line with Retry, at the top of a body whose content did not load. */
export function LoadErrorBanner({
    text,
    onRetry,
    retrying,
    tone = "destructive",
}: LoadErrorBannerProps) {
    const t = useT(commonCatalog)
    const block = usePassesFocusOut<HTMLDivElement>()
    return (
        <div ref={block}>
            <Banner
                tone={tone}
                actions={[
                    {
                        label: t("common.retry"),
                        busyLabel: t("common.retrying"),
                        onSelect: onRetry,
                        busy: retrying,
                    },
                ]}
            >
                {text}
            </Banner>
        </div>
    )
}
