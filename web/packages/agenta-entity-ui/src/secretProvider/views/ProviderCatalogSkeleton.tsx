import {ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"

/** The catalog's shape while the project's connections load. */
export const ProviderCatalogSkeleton = () => (
    <PaneBody>
        <ListGroupSkeleton label rows={2} />
        <ListGroupSkeleton label rows={6} />
    </PaneBody>
)
