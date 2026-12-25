import {Robot} from "@phosphor-icons/react"

/** The tile a service account wears in place of a person's initial. */
export const ServiceAccountIcon = () => (
    <span
        aria-hidden
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-secondary text-muted-foreground"
    >
        <Robot size={16} />
    </span>
)
