import {createContext, useContext} from "react"

import {providerConnectionsAtom, type ProviderConnection} from "@agenta/entities/secret"
import {useAtomValue} from "jotai"

import type {OrganizationConnectionScope} from "../OrganizationProjectsSection"
import type {ProviderOwnerChoice} from "../ProviderConnectionCard"

/** Whose connections a provider view reads and writes. */
export type ProviderOwnerScope =
    | {kind: "project"; connections: readonly ProviderConnection[]}
    /** The view saves on the organization's routes and offers "Projects that can use it". */
    | {
          kind: "organization"
          connections: readonly ProviderConnection[]
          organization: OrganizationConnectionScope
      }

/**
 * The owners a host offers in place of the project alone (Settings › AI providers). With two, a
 * subscription view asks which one signs in.
 */
export const ProviderOwnersContext = createContext<readonly ProviderOwnerScope[] | null>(null)

/** "Who can use it" for a new connection of a kind, for a manager of the organization's. */
export const ProviderOwnerChoiceContext = createContext<
    ((kind: string) => ProviderOwnerChoice | undefined) | null
>(null)

/** The owners of this host, the project's own connections when it names none. */
export const useProviderOwners = (): readonly [ProviderOwnerScope, ...ProviderOwnerScope[]] => {
    const owners = useContext(ProviderOwnersContext)
    const connections = useAtomValue(providerConnectionsAtom)
    const [first, ...rest] = owners ?? []
    return first ? [first, ...rest] : [{kind: "project", connections}]
}
