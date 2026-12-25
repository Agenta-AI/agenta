import {FieldSkeleton, ItemHeroSkeleton, ListGroupSkeleton} from "@agenta/ui/composed"

/** The loading shape of an automation: its head, On, Runs, Settings. */
export const AutomationViewSkeleton = () => (
    <>
        <ItemHeroSkeleton />
        <ListGroupSkeleton rows={1} mark={false} end />
        <ListGroupSkeleton rows={3} label lines={2} />
        <FieldSkeleton />
        <FieldSkeleton control="area" />
    </>
)
