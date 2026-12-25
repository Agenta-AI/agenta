import {driveNamesBySlugAtomFamily} from "@agenta/entities/drive"
import {useAtomValue} from "jotai"

/**
 * The names of the drives a tool call names by slug, by slug. Undefined until the lookup answers;
 * a slug the project has no drive for is left out, so the card keeps showing that slug.
 */
export const useDriveNames = (
    slugs: readonly string[] | undefined,
): Readonly<Record<string, string>> | undefined =>
    useAtomValue(driveNamesBySlugAtomFamily(slugs?.join("\n") ?? ""))
