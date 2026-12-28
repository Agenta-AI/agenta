import type {ReactNode} from "react"

/**
 * A file, folder, agent or saved change named inside a sentence: no box, only a dotted underline.
 * On a link or a button it turns solid on hover, on focus and while its card is open.
 */
export const INLINE_REF =
    "inline-flex h-[1lh] max-w-full items-center gap-1 rounded-xs border-0 bg-transparent p-0 align-top font-medium text-foreground underline decoration-dotted decoration-auto underline-offset-3 [text-decoration-color:color-mix(in_srgb,var(--muted-foreground)_50%,transparent)] focus-ring [&:is(a,button)]:cursor-pointer [&:is(a,button):is(:hover,:focus-visible,[aria-expanded=true],[data-state=open])]:decoration-solid [&:is(a,button):is(:hover,:focus-visible,[aria-expanded=true],[data-state=open])]:[text-decoration-color:currentColor]"

/** An inline reference's 14px muted icon and its name; the name is cut when the line is short. */
export const InlineRefLabel = ({icon, children}: {icon: ReactNode; children: ReactNode}) => (
    <>
        <span className="flex shrink-0 text-muted-foreground">{icon}</span>
        <span className="min-w-0 truncate">{children}</span>
    </>
)
