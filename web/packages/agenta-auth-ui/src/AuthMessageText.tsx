import {CONTACT_SALES_URL, splitContactSalesLink} from "@agenta/auth"

/** An auth message as text, with "Contact sales" linked when sign-ups are paused. */
export const AuthMessageText = ({text}: {text?: string}) => {
    const parts = splitContactSalesLink(text)
    if (!parts) return <>{text}</>
    return (
        <>
            {parts.before}
            <a
                href={CONTACT_SALES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-4"
            >
                {parts.linkText}
            </a>
            {parts.after}
        </>
    )
}
