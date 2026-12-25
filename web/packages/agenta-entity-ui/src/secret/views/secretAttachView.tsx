import {PaneBody} from "@agenta/ui/pane"
import {defineView} from "@agenta/ui/view-stack"

import {lazyView} from "../../DrillInView/SchemaControls/agentTemplate/views/lazyView"
import type {AgentSecretRequestSeed, SecretOwner} from "../agentSecretRules"
import {SecretAttachSkeleton} from "../attach/SecretAttachSkeleton"

export interface SecretAttachViewParams {
    /** The attachment to edit, by its environment variable. Absent: a new attachment. */
    envVar?: string
    /** What the agent asked for: the new secret's name, variable and reason are filled in. */
    request?: AgentSecretRequestSeed
    /** "create" opens on a new secret, as the chat's secret dock asks. */
    initialMode?: "existing" | "create"
    /** Who owns a new secret until the person picks. Absent: only me. */
    owner?: SecretOwner
}

/**
 * "Attach a secret". The attach saves a new agent version at once, as production
 * does (`commitAgentCredentialsAtom`); a new secret goes to the vault first.
 */
export const secretAttachView = defineView<SecretAttachViewParams>({
    id: "agent.secret.attach",
    apply: "on_save",
    section: "secrets",
    Component: lazyView(
        () => import("./SecretAttachViewBody"),
        <PaneBody>
            <SecretAttachSkeleton />
        </PaneBody>,
    ),
})
