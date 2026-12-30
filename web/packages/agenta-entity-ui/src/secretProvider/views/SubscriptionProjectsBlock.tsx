import {Banner} from "@agenta/ui/composed"

import OrganizationProjectsSection, {
    type OrganizationConnectionScope,
} from "../OrganizationProjectsSection"
import type {useOrganizationProjectsDraft} from "../useOrganizationProjectsDraft"

/** An organization subscription's "Projects that can use it", with the failure of its save. */
export const SubscriptionProjectsBlock = ({
    organization,
    draft,
}: {
    organization: OrganizationConnectionScope
    draft: ReturnType<typeof useOrganizationProjectsDraft>
}) => (
    <div className="flex flex-col gap-2 text-meta">
        <OrganizationProjectsSection
            scope={organization}
            value={draft.projects}
            onChange={draft.setProjects}
            saved={draft.saved}
        />
        {draft.error ? <Banner tone="destructive">{draft.error}</Banner> : null}
    </div>
)
