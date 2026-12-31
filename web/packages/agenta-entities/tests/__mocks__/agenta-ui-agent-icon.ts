/** `@agenta/ui/agent-icon` for node-env tests: the real colour maths, a small catalog. */
import {AGENT_ICON_GLYPHS} from "../../../agenta-ui/src/icons/agent-icon/colors"

export {agentIconForId, isHexColor} from "../../../agenta-ui/src/icons/agent-icon/colors"

export const TEST_CATALOG = [
    {name: "robot", tags: [], categories: [], path: "<path d='M1 1'/>"},
    {name: "brain", tags: [], categories: [], path: "<path d='M2 2'/>"},
    // Every default glyph resolves, so an unstyled agent's look can be read back.
    ...AGENT_ICON_GLYPHS.filter((name) => name !== "robot" && name !== "brain").map((name) => ({
        name,
        tags: [],
        categories: [],
        path: `<path id='${name}'/>`,
    })),
]

export const loadAgentIconCatalog = async () => TEST_CATALOG
