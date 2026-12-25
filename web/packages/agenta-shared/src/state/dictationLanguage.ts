import {atomWithStorage} from "jotai/utils"

import {stringStorage} from "./stringStorage"

/** Locale the person dictates in, apart from the UI language; `null` follows the browser. */
export const dictationLanguageAtom = atomWithStorage<string | null>(
    "agenta:agent-chat:dictation-language",
    null,
    stringStorage,
)

/** Locales with a regional accent model in the Chrome and Safari recognisers. */
export const DICTATION_LANGUAGES = [
    "en-US",
    "en-GB",
    "en-AU",
    "en-CA",
    "en-IN",
    "en-NG",
    "en-PH",
    "en-SG",
    "en-ZA",
    "bn-BD",
    "bn-IN",
    "hi-IN",
    "ur-PK",
    "ar-SA",
    "de-DE",
    "es-ES",
    "es-MX",
    "fr-FR",
    "fr-CA",
    "it-IT",
    "ja-JP",
    "ko-KR",
    "nl-NL",
    "pl-PL",
    "pt-BR",
    "pt-PT",
    "ru-RU",
    "tr-TR",
    "id-ID",
    "vi-VN",
    "zh-CN",
    "zh-TW",
] as const

export const browserDictationLanguage = (): string =>
    (typeof navigator !== "undefined" && navigator.language) || "en-US"
