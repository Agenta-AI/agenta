import {activeLanguageAtom, useT} from "@agenta/i18n"
import settingsPreferencesCatalog from "@agenta/i18n/catalogs/settings.preferences"
import {
    browserDictationLanguage,
    DICTATION_LANGUAGES,
    dictationLanguageAtom,
} from "@agenta/shared/state"
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from "@agenta/ui/ui"
import {useAtom, useAtomValue} from "jotai"

import {SettingsSection} from "./shared/SettingsSection"

/** Radix Select rejects an empty value, so the browser default needs its own token. */
const BROWSER_DEFAULT = "browser"

/** Names a locale ("English (India)") in the UI language, so the list needs no translation. */
const localeNamer = (uiLanguage: string): ((code: string) => string) => {
    const names = new Intl.DisplayNames(uiLanguage, {type: "language"})
    return (code) => {
        try {
            return names.of(code) ?? code
        } catch {
            return code
        }
    }
}

export const DictationLanguagePicker = () => {
    const t = useT(settingsPreferencesCatalog)
    const [dictationLanguage, setDictationLanguage] = useAtom(dictationLanguageAtom)
    const localeName = localeNamer(useAtomValue(activeLanguageAtom))
    const label = (value: string) =>
        value === BROWSER_DEFAULT
            ? t("settings.preferences.dictationBrowserLanguage", {
                  language: localeName(browserDictationLanguage()),
              })
            : localeName(value)
    const value = dictationLanguage ?? BROWSER_DEFAULT

    return (
        <SettingsSection
            title={t("settings.preferences.dictationLanguage")}
            description={t("settings.preferences.dictationLanguageDescription")}
            framed={false}
        >
            <Select
                value={value}
                onValueChange={(next) =>
                    setDictationLanguage(next === BROWSER_DEFAULT ? null : next)
                }
            >
                <SelectTrigger
                    className="w-full max-w-xs"
                    aria-label={t("settings.preferences.dictationLanguage")}
                >
                    <SelectValue>{label(value)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                    {[BROWSER_DEFAULT, ...DICTATION_LANGUAGES].map((option) => (
                        <SelectItem key={option} value={option}>
                            {label(option)}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </SettingsSection>
    )
}
