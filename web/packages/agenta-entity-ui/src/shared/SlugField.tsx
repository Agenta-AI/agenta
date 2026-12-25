import {useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import secretFormCatalog from "@agenta/i18n/catalogs/entityUi.secretForm"
import {HeightCollapse} from "@agenta/ui/layout"
import {Button, Field, Input} from "@agenta/ui/ui"

/**
 * The slug under a Name field: one quiet line that follows the name, and a field in its place on
 * Edit. Without `onChange` (a saved item) it is the line alone.
 */
export const SlugField = ({
    slug,
    name,
    error,
    help,
    onChange,
}: {
    slug: string
    /** A name that gives no slug (no ASCII letters) opens the field. */
    name: string
    /** The API refused the slug; it opens the field, so the person can fix it there. */
    error: string | null
    help?: string
    onChange?: (next: string) => void
}) => {
    const t = useT(secretFormCatalog, commonCatalog)
    const [opened, setOpened] = useState(false)
    const open = Boolean(onChange) && (opened || Boolean(error) || Boolean(name.trim() && !slug))
    return (
        <>
            <HeightCollapse open={!open}>
                <p className="m-0 flex min-h-5 min-w-0 items-center gap-1 pt-1 text-meta text-muted-foreground">
                    {slug ? (
                        <>
                            <span className="min-w-0 truncate" title={slug}>
                                {t("entityUi.secretForm.slug")}:{" "}
                                <span className="font-mono">{slug}</span>
                            </span>
                            {onChange ? (
                                <>
                                    <span aria-hidden>·</span>
                                    <Button
                                        type="button"
                                        variant="link"
                                        size="sm"
                                        className="h-auto shrink-0 p-0 text-meta text-muted-foreground"
                                        aria-label={t("entityUi.secretForm.editSlug")}
                                        onClick={() => setOpened(true)}
                                    >
                                        {t("common.edit")}
                                    </Button>
                                </>
                            ) : null}
                        </>
                    ) : null}
                </p>
            </HeightCollapse>
            {onChange ? (
                <HeightCollapse open={open} contentClassName="pt-3" lazy>
                    <Field
                        label={t("entityUi.secretForm.slug")}
                        error={error ?? undefined}
                        tooltip={help}
                    >
                        <Input
                            className="font-mono"
                            autoFocus={opened || Boolean(error)}
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="github-token"
                            value={slug}
                            onChange={(event) => {
                                // Typed text keeps the field open, also while it is empty.
                                setOpened(true)
                                onChange(event.target.value)
                            }}
                        />
                    </Field>
                </HeightCollapse>
            ) : null}
        </>
    )
}
