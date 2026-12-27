import {useId} from "react"

import {useT} from "@agenta/i18n"
import publishCatalog from "@agenta/i18n/catalogs/publish"
import {Field, Switch, Textarea} from "@agenta/ui/ui"

export interface EmbedDomains {
    restricted: boolean
    origins: string
}

/** The "Limit to these domains" switch and the list; with the switch off, any site may embed the agent. */
export const EmbedDomainsField = ({
    value,
    error,
    onChange,
}: {
    value: EmbedDomains
    error: string | null
    onChange: (patch: Partial<EmbedDomains>) => void
}) => {
    const t = useT(publishCatalog)
    const switchId = useId()
    return (
        <>
            <Field
                label={t("publish.restrictDomainsToggle")}
                tooltip={t("publish.specificDomainsInfo")}
                htmlFor={switchId}
                labelEnd={
                    <Switch
                        id={switchId}
                        size="sm"
                        checked={value.restricted}
                        onCheckedChange={(restricted) => onChange({restricted})}
                        data-testid="agent-embed-restricted"
                    />
                }
            >
                {null}
            </Field>
            {value.restricted ? (
                <Field
                    label={t("publish.domains")}
                    tooltip={t("publish.domainsHint")}
                    error={error ?? undefined}
                >
                    <Textarea
                        rows={3}
                        className="font-mono text-code"
                        placeholder={"https://example.com\nhttps://*.example.com"}
                        value={value.origins}
                        onChange={(e) => onChange({origins: e.target.value})}
                        data-testid="agent-embed-origins"
                    />
                </Field>
            ) : null}
        </>
    )
}
