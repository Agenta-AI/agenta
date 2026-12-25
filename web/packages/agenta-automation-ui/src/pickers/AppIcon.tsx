/** An app's logo at 16px, or its first letter. */
export const AppIcon = ({logo, label}: {logo?: string | null; label: string}) =>
    logo ? (
        <img src={logo} alt="" className="size-4 shrink-0 rounded-sm object-contain" />
    ) : (
        <span
            aria-hidden
            className="flex size-4 shrink-0 items-center justify-center rounded-sm bg-secondary text-caption font-medium uppercase text-muted-foreground"
        >
            {label.trim().charAt(0) || "?"}
        </span>
    )
