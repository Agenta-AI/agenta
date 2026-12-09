/**
 * @vitest-environment jsdom
 *
 * The volume label on an approval card follows the app language; a third-party tool's own
 * field name stays as it is. English is pinned in approvalVolumeLabels.test.ts.
 */
import {activeLanguageAtom, type Language} from "@agenta/i18n"
import {languageAtom, useLanguageSync} from "@agenta/i18n/language"
import {renderHook, waitFor} from "@testing-library/react"
import {getDefaultStore} from "jotai"
import {afterAll, beforeAll, describe, expect, it} from "vitest"

import {describeApproval} from "../../../src/model/approvalPreview"

const VOLUME_ID = "01a03952-d243-7890-aafa-8f1c6a42672a"

const store = getDefaultStore()

const gate = (toolName: string, input: unknown) => ({toolName, input, manifest: undefined}) as never

const titles = (toolName: string, input: unknown) =>
    describeApproval(gate(toolName, input)).items.map((item) => item.title)

/** The catalogs load by dynamic import, which is slow while many test files run in parallel. */
const LOAD_TIMEOUT_MS = 10_000

/** Switches the language the way the app does, and waits until its catalogs have loaded. */
const switchLanguage = async (language: Language) => {
    store.set(languageAtom, language)
    const {unmount} = renderHook(() => useLanguageSync())
    await waitFor(() => expect(store.get(activeLanguageAtom)).toBe(language), {
        timeout: LOAD_TIMEOUT_MS,
    })
    unmount()
}

describe("volume approval label in Japanese", () => {
    let previous: {chosen: Language; active: Language}
    beforeAll(async () => {
        previous = {chosen: store.get(languageAtom), active: store.get(activeLanguageAtom)}
        await switchLanguage("ja-JP")
    }, LOAD_TIMEOUT_MS + 5_000)
    afterAll(() => {
        store.set(languageAtom, previous.chosen)
        store.set(activeLanguageAtom, previous.active)
    })

    it("translates the Volume row of a volume tool", async () => {
        await waitFor(
            () => expect(titles("write_drive", {drive_id: VOLUME_ID})).toEqual(["ボリューム"]),
            {timeout: LOAD_TIMEOUT_MS},
        )
    })

    it("keeps a third-party tool's own field name", () => {
        expect(titles("upload_file", {drive_id: VOLUME_ID})).toEqual(["Drive id"])
    })
})
