import {AgentConfigSkeleton} from "@agenta/entity-ui/drill-in"

/** An agent tab's Agent or Automations pane tab while the configuration loads. */
export const AgentPaneConfigSkeleton = () => (
    // The loaded tab's 16px line; the cards hang 10px out of it, as loaded.
    <div className="h-full px-4">
        <AgentConfigSkeleton />
    </div>
)
