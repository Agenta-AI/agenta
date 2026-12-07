/**
 * Which chat links name an agent of the builder page's project: the link `agent_page_url` writes
 * (`<origin>/m/w/<ws>/p/<project>/agents/<agent>`), the old `/w/...` spelling, and both without
 * the origin. Anything else stays an ordinary link.
 */
import {describe, expect, it} from "vitest"

import {agentIdOfLink} from "@/features/builder-page/agentLink"

const ORIGIN = "https://app.example.com"
const PROJECT = "0190a8b2-0000-7000-8000-00000000aaaa"
const AGENT = "0190a8b2-0000-7000-8000-00000000bbbb"
const OTHER_PROJECT = "0190a8b2-0000-7000-8000-00000000cccc"
const WS = "0190a8b2-0000-7000-8000-00000000dddd"

const read = (href: string) => agentIdOfLink(href, PROJECT, ORIGIN)

describe("agentIdOfLink", () => {
    it("reads the agent of this project in every spelling of its page", () => {
        for (const href of [
            `${ORIGIN}/m/w/${WS}/p/${PROJECT}/agents/${AGENT}`,
            `${ORIGIN}/w/${WS}/p/${PROJECT}/agents/${AGENT}`,
            `/m/w/${WS}/p/${PROJECT}/agents/${AGENT}`,
            `/w/${WS}/p/${PROJECT}/agents/${AGENT}`,
            `${ORIGIN}/m/w/${WS}/p/${PROJECT}/agents/${AGENT}/`,
            `${ORIGIN}/m/w/${WS}/p/${PROJECT.toUpperCase()}/agents/${AGENT.toUpperCase()}`,
        ]) {
            expect(read(href), href).toBe(AGENT)
        }
    })

    it("leaves every other link to the browser", () => {
        for (const href of [
            // Another site, another scheme or port of this one, another project.
            `https://example.com/m/w/${WS}/p/${PROJECT}/agents/${AGENT}`,
            `http://app.example.com/m/w/${WS}/p/${PROJECT}/agents/${AGENT}`,
            `https://app.example.com:8443/m/w/${WS}/p/${PROJECT}/agents/${AGENT}`,
            `${ORIGIN}/m/w/${WS}/p/${OTHER_PROJECT}/agents/${AGENT}`,
            // A view of the agent page, or a page under it: the pane tab cannot show it as linked.
            `${ORIGIN}/m/w/${WS}/p/${PROJECT}/agents/${AGENT}?view=sessions`,
            `${ORIGIN}/m/w/${WS}/p/${PROJECT}/agents/${AGENT}#top`,
            `${ORIGIN}/m/w/${WS}/p/${PROJECT}/agents/${AGENT}/sessions/x`,
            // Other pages of the project.
            `${ORIGIN}/m/w/${WS}/p/${PROJECT}/agents/new`,
            `${ORIGIN}/m/w/${WS}/p/${PROJECT}/agents`,
            `${ORIGIN}/m/w/${WS}/p/${PROJECT}/automations/${AGENT}`,
            // Relative spellings a browser resolves against the chat's own address.
            `agents/${AGENT}`,
            `./m/w/${WS}/p/${PROJECT}/agents/${AGENT}`,
            // Not a page link at all.
            `mailto:someone@example.com`,
            "#section",
            "",
            "not a url",
        ]) {
            expect(read(href), href).toBeNull()
        }
    })
})
