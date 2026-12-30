import {useMemo} from "react"

import {PreferencesPage, usePreferenceBindings, type ThemePickerProps} from "@agenta/settings-ui"
import {useIsExpandedWindow} from "@agenta/ui/hooks"
import {useThemeMode, useThemeOptions} from "@agenta/ui/theme"

/** Mobile binding for the shared preferences page; switches share storage with the desktop. */
export const PreferencesTab = () => {
    const {themeMode, setMode} = useThemeMode()
    const themeOptions = useThemeOptions()
    const theme = useMemo<ThemePickerProps>(
        () => ({
            options: themeOptions,
            mode: themeMode,
            onSelect: (mode) => setMode(mode as typeof themeMode),
        }),
        [themeMode, setMode, themeOptions],
    )
    const {"inset-layout": insetLayout, ...bindings} = usePreferenceBindings()
    // No switch where it changes nothing.
    const expanded = useIsExpandedWindow()

    return (
        <PreferencesPage
            theme={theme}
            showLanguage
            bindings={expanded ? {...bindings, "inset-layout": insetLayout} : bindings}
        />
    )
}
