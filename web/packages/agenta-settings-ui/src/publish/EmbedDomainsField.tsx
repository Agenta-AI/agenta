import {useT} from "@agenta/i18n"
import publishCatalog from "@agenta/i18n/catalogs/publish"
import {Textarea} from "@agenta/ui/ui"

/** The domains that may show the chat. Empty: only the preview inside Agenta shows it. */
export const EmbedDomainsField = ({
    id,
    value,
    error,
    onChange,
}: {
    id: string
    /** One origin per line, as the owner typed them. */
    value: string
    /** A refused list, shown under the text area. */
    error: string | null
    onChange: (origins: string) => void
}) => {
    const t = useT(publishCatalog)
    return (
        <div className="flex flex-col gap-1.5">
            <Textarea
                id={id}
                aria-label={t("publish.specificDomains")}
                aria-invalid={error ? true : undefined}
                rows={3}
                placeholder={"https://example.com\nhttps://*.example.com"}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                data-testid="agent-embed-origins"
            />
            {error ? (
                <span
                    role="alert"
                    className="text-label text-destructive"
                    data-testid="agent-embed-origins-error"
                >
                    {error}
                </span>
            ) : (
                <span className="text-label text-muted-foreground">{t("publish.domainsHint")}</span>
            )}
        </div>
    )
}
