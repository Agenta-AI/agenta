/**
 * The value of one entry of the "Secret" select. A project secret and an organization secret are
 * named by their slug, each with its own prefix, and a person's own secret by its id, so the
 * lists cannot clash.
 */
export const NEW_SECRET = "__new__"

const SHARED = "shared:"
const ORGANIZATION = "organization:"
const USER = "user:"

export type SecretChoice =
    | {kind: "none"}
    | {kind: "new"}
    | {kind: "shared"; slug: string; namespace?: "organization"}
    | {kind: "user"; secretId: string}

export const sharedSecretValue = (slug: string, organization = false) =>
    `${organization ? ORGANIZATION : SHARED}${slug}`
export const userSecretValue = (secretId: string) => `${USER}${secretId}`

export const readSecretChoice = (value: string): SecretChoice => {
    if (value === NEW_SECRET) return {kind: "new"}
    if (value.startsWith(SHARED) && value.length > SHARED.length)
        return {kind: "shared", slug: value.slice(SHARED.length)}
    if (value.startsWith(ORGANIZATION) && value.length > ORGANIZATION.length)
        return {
            kind: "shared",
            slug: value.slice(ORGANIZATION.length),
            namespace: "organization",
        }
    if (value.startsWith(USER) && value.length > USER.length)
        return {kind: "user", secretId: value.slice(USER.length)}
    return {kind: "none"}
}
