/**
 * @vitest-environment jsdom
 *
 * A card that is on screen when the language changes shows its rows in the new language. The
 * card caches its description, so the cache has to follow the language too (the model test in
 * model/approvalVolumeLabelsLanguage.test.ts describes the gate again and cannot see this).
 */
import {act} from "react"

import {activeLanguageAtom, type Language} from "@agenta/i18n"
import {languageAtom, useLanguageSync} from "@agenta/i18n/language"
import {renderHook, waitFor} from "@testing-library/react"
import {getDefaultStore} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it} from "vitest"

import {ApprovalCard} from "../../src/components/ApprovalCard"

const VOLUME_ID = "01a03952-d243-7890-aafa-8f1c6a42672a"

/** The catalogs load by dynamic import, which is slow while many test files run in parallel. */
const LOAD_TIMEOUT_MS = 10_000

const store = getDefaultStore()

;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

/** Switches the language the way the app does, and waits until its catalogs have loaded. */
const switchLanguage = async (language: Language) => {
    store.set(languageAtom, language)
    const {unmount} = renderHook(() => useLanguageSync())
    await waitFor(() => expect(store.get(activeLanguageAtom)).toBe(language), {
        timeout: LOAD_TIMEOUT_MS,
    })
    unmount()
}

describe("an approval card on screen when the language changes", () => {
    let previous: {chosen: Language; active: Language}
    let host: HTMLDivElement
    let root: Root

    beforeEach(() => {
        previous = {chosen: store.get(languageAtom), active: store.get(activeLanguageAtom)}
        host = document.createElement("div")
        document.body.appendChild(host)
        root = createRoot(host)
    })
    afterEach(() => {
        act(() => root.unmount())
        host.remove()
        store.set(languageAtom, previous.chosen)
        store.set(activeLanguageAtom, previous.active)
    })

    it(
        "shows the Volume row in the new language",
        async () => {
            act(() => {
                root.render(
                    <ApprovalCard
                        approvals={[
                            {
                                approvalId: "a1",
                                toolName: "write_drive",
                                input: {drive_id: VOLUME_ID},
                            },
                        ]}
                        onRespond={() => undefined}
                    />,
                )
            })
            const toggle = host.querySelector<HTMLButtonElement>("button[aria-expanded]")
            if (toggle?.getAttribute("aria-expanded") === "false") act(() => toggle.click())
            expect(host.textContent).toContain("Volume")

            await switchLanguage("ja-JP")

            await waitFor(() => expect(host.textContent).toContain("ボリューム"), {
                timeout: LOAD_TIMEOUT_MS,
            })
        },
        LOAD_TIMEOUT_MS * 2 + 5_000,
    )
})
