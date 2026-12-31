import {describe, expect, it} from "vitest"

import {acceptsAnySecret, canSaveSecrets} from "../../src/channels/helpers"
import type {ChannelConnection, ChannelSetupField, ChannelStatus} from "../../src/channels/types"

const field = (name: string): ChannelSetupField => ({
    name,
    label: name,
    secret: true,
    required: true,
})
const FIELDS = [field("first"), field("second")]

const canSave = (platform: string, status: ChannelStatus, ...filled: string[]) =>
    canSaveSecrets({platform, status} as ChannelConnection, FIELDS, ({name}) =>
        filled.includes(name),
    )

describe("new secrets of a connection", () => {
    it.each(["slack", "telegram", "whatsapp", "discord", "teams"])(
        "needs the first secret on %s",
        (platform) => {
            expect(canSave(platform, "connected", "first")).toBe(true)
            expect(canSave(platform, "connected", "second")).toBe(false)
            expect(canSave(platform, "revoked", "second")).toBe(false)
        },
    )

    it("accepts any one secret on Linear", () => {
        expect(canSave("linear", "connected", "first")).toBe(true)
        expect(canSave("linear", "connected", "second")).toBe(true)
        expect(canSave("linear", "connected")).toBe(false)
    })

    it("needs the first secret on Linear after Linear refused the old one", () => {
        expect(canSave("linear", "revoked", "second")).toBe(false)
        expect(canSave("linear", "revoked", "first")).toBe(true)
        expect(acceptsAnySecret({platform: "linear", status: "revoked"} as never)).toBe(false)
    })
})
