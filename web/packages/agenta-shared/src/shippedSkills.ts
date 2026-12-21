/**
 * The skills Agenta ships, by the name the agent calls them: the Builder's two
 * (`builder_agent.py`) and the platform's (`agenta_builtins.py`). Past names stay, because old
 * chats keep them.
 *
 * Kept by hand. The API test `test_shipped_skill_names_parity.py` fails when one is missing.
 */
export const SHIPPED_SKILL_NAMES: ReadonlySet<string> = new Set([
    "agenta-getting-started",
    "build-an-agent",
    "builder-learning",
    "builder-manage-project-agents",
    "create-template",
    "manage-project-agents",
])

/** The folder of the Builder's notes (`BUILDER_LEARNING_DRIVE_SLUG`). */
const NOTES_FOLDER = /(?:^|[/-])__ag__builder__learning(?:\/|$)/

const SKILL_FOLDER = /(?:^|\/)skills\/([^/]+)/

/** A file of a shipped skill, or of the Builder's notes. */
export const isShippedSkillPath = (path: string): boolean =>
    NOTES_FOLDER.test(path) || SHIPPED_SKILL_NAMES.has(SKILL_FOLDER.exec(path)?.[1] ?? "")
