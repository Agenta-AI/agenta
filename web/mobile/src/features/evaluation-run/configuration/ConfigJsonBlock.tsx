import {useMemo} from "react"

import {FieldFold} from "@agenta/chat/value-view"
import {useT} from "@agenta/i18n"
import runConfigurationCatalog from "@agenta/i18n/catalogs/evaluations.runConfiguration"
import {CodeBlock} from "@agenta/settings-ui/code-block"

/**
 * A stored value as read-only JSON (KIT-07): the shared code block, folded after 8 lines like a
 * long field in the drawer.
 */
export const ConfigJsonBlock = ({value}: {value: unknown}) => {
    const t = useT(runConfigurationCatalog)
    const text = useMemo(() => JSON.stringify(value, null, 2) ?? "", [value])
    return (
        <CodeBlock
            label={t("evaluations.runConfiguration.json")}
            code={text}
            maxHeightClass=""
            wrapBody={(body) => <FieldFold text={text}>{body}</FieldFold>}
            data-testid="config-json"
        />
    )
}
