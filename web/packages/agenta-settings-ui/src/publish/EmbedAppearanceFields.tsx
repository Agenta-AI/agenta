import {useId, useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import publishCatalog from "@agenta/i18n/catalogs/publish"
import {getInitials} from "@agenta/ui/components/presentational"
import {AutosizeTextarea, Segmented} from "@agenta/ui/composed"
import {Field, Input, InputGroup, InputGroupAddon, InputGroupInput} from "@agenta/ui/ui"

import {ACCENT, HTTP_URL, type EmbedAppearance, type EmbedErrors, type EmbedTheme} from "./embedApi"

const THEMES = ["system", "light", "dark"] as const satisfies readonly EmbedTheme[]

/** The avatar as the widget shows it: the image, or the initials on the accent color. */
const AvatarPreview = ({name, url, accent}: {name: string; url: string; accent: string}) => {
    const [broken, setBroken] = useState<string | null>(null)
    return HTTP_URL.test(url) && broken !== url ? (
        <img
            src={url}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setBroken(url)}
            className="size-6 flex-none rounded-sm object-cover"
            data-testid="agent-embed-avatar-preview"
        />
    ) : (
        <span
            className={`flex size-6 flex-none items-center justify-center rounded-sm text-caption font-semibold ${
                accent ? "text-primary-foreground" : "bg-muted text-foreground"
            }`}
            style={accent ? {backgroundColor: accent} : undefined}
            data-testid="agent-embed-avatar-preview"
        >
            {getInitials(name)}
        </span>
    )
}

/** How the chat looks and opens on the website. */
export const EmbedAppearanceFields = ({
    name,
    value,
    errors,
    onChange,
}: {
    /** The embed's name, for the initials. */
    name: string
    value: EmbedAppearance
    errors: EmbedErrors
    onChange: (patch: Partial<EmbedAppearance>) => void
}) => {
    const t = useT(commonCatalog, publishCatalog)
    const avatarId = useId()
    const accentId = useId()
    const typedAccent = value.accent.trim()
    const accent = ACCENT.test(typedAccent) ? typedAccent : ""
    const themeText: Record<EmbedTheme, string> = {
        system: t("common.system"),
        light: t("common.light"),
        dark: t("common.dark"),
    }
    return (
        <>
            <Field label={t("publish.greeting")}>
                <AutosizeTextarea
                    autoSize={{minRows: 1, maxRows: 4}}
                    value={value.greeting}
                    onChange={(e) => onChange({greeting: e.target.value})}
                    data-testid="agent-embed-greeting"
                />
            </Field>
            <Field
                optional
                label={t("publish.avatarUrl")}
                htmlFor={avatarId}
                error={errors.avatar ?? undefined}
            >
                <InputGroup className="in-data-[part-size=phone]:h-[var(--phone-field)]">
                    <InputGroupAddon>
                        <AvatarPreview
                            name={name.trim() || t("publish.assistant")}
                            url={value.avatarUrl.trim()}
                            accent={accent}
                        />
                    </InputGroupAddon>
                    <InputGroupInput
                        id={avatarId}
                        aria-invalid={errors.avatar ? true : undefined}
                        placeholder="https://"
                        value={value.avatarUrl}
                        onChange={(e) => onChange({avatarUrl: e.target.value})}
                    />
                </InputGroup>
            </Field>
            <Field
                label={t("publish.accent")}
                htmlFor={accentId}
                error={errors.accent ?? undefined}
            >
                <InputGroup className="in-data-[part-size=phone]:h-[var(--phone-field)]">
                    {accent ? (
                        <InputGroupAddon>
                            <span
                                aria-hidden
                                className="size-4 flex-none rounded-sm"
                                style={{backgroundColor: accent}}
                                data-testid="agent-embed-accent-swatch"
                            />
                        </InputGroupAddon>
                    ) : null}
                    <InputGroupInput
                        id={accentId}
                        aria-invalid={errors.accent ? true : undefined}
                        className="font-mono text-code"
                        placeholder="#2563eb"
                        value={value.accent}
                        onChange={(e) => onChange({accent: e.target.value})}
                        data-testid="agent-embed-accent"
                    />
                </InputGroup>
            </Field>
            {value.starters.map((starter, index) => (
                <Field
                    key={index}
                    optional
                    label={t("publish.starterPromptLabel", {number: index + 1})}
                >
                    <Input
                        value={starter}
                        onChange={(e) =>
                            onChange({
                                starters: value.starters.map((each, i) =>
                                    i === index ? e.target.value : each,
                                ),
                            })
                        }
                        data-testid={`agent-embed-starter-${index}`}
                    />
                </Field>
            ))}
            <Field label={t("publish.theme")}>
                <Segmented
                    block
                    size="compact"
                    className="shadow-none in-data-[part-size=phone]:h-[var(--phone-field)]"
                    aria-label={t("publish.theme")}
                    options={THEMES.map((theme) => ({value: theme, label: themeText[theme]}))}
                    value={value.theme}
                    onChange={(next) => {
                        const theme = THEMES.find((each) => each === next)
                        if (theme) onChange({theme})
                    }}
                    data-testid="agent-embed-theme"
                />
            </Field>
        </>
    )
}
