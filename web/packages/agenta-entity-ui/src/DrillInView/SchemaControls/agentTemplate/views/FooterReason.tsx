/** Why Save is off, at the left of the footer. A long one is cut, with its text as the tooltip. */
export const FooterReason = ({children}: {children: string}) => (
    <span title={children} className="min-w-0 truncate text-meta font-normal text-muted-foreground">
        {children}
    </span>
)
