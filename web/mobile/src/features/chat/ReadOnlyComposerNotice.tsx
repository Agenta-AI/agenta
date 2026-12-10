import {ContentRail} from "@/components/ContentRail"

/**
 * Replaces the composer for a reader who cannot send; dashed and muted so it never reads as a
 * message.
 */
export const ReadOnlyComposerNotice = ({text}: {text: string}) => (
    <div className="bg-background shrink-0 px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
        <ContentRail>
            <div
                role="note"
                data-testid="read-only-composer"
                className="border-border-strong bg-foreground/4 text-muted-foreground flex min-h-27 items-center justify-center rounded-lg border border-dashed px-6 py-4 text-center text-body [text-wrap:pretty]"
            >
                {text}
            </div>
        </ContentRail>
    </div>
)
