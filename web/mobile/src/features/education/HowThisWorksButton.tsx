import {useT} from "@agenta/i18n"
import educationGuidesCatalog from "@agenta/i18n/catalogs/education.guides"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {PlayCircle, Question} from "@phosphor-icons/react"
import {useSetAtom} from "jotai"

import {openFeatureGuideAtom} from "./featureGuideAtom"
import {FEATURE_GUIDES, type FeatureGuideKey} from "./featureGuides"

/** The populated page's quiet way back to the walkthrough; renders nothing until there is a video. */
export const HowThisWorksButton = ({
    guide,
    iconOnly = false,
    className,
}: {
    guide: FeatureGuideKey
    /** The "?" with its text in a tooltip. */
    iconOnly?: boolean
    className?: string
}) => {
    const t = useT(educationGuidesCatalog, navigationCatalog)
    const openGuide = useSetAtom(openFeatureGuideAtom)
    const {title, headline, howItWorks, docsUrl, video} = FEATURE_GUIDES[guide]
    if (!video) return null

    const open = () => openGuide({title: t(title), headline: t(headline), docsUrl, video})
    if (iconOnly)
        return (
            <SimpleTooltip title={t(howItWorks)}>
                <Button
                    variant="ghost"
                    size="icon"
                    className={className}
                    aria-label={t(howItWorks)}
                    onClick={open}
                >
                    <Question aria-hidden />
                </Button>
            </SimpleTooltip>
        )
    return (
        <Button variant="ghost" className={className} onClick={open}>
            <PlayCircle aria-hidden />
            {t(howItWorks)}
        </Button>
    )
}
