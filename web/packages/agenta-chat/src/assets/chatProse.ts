/**
 * Streamdown's built-in classes assume a 14–30px type scale; the app sets its own body scale
 * (text-body, and 16px on the phone scale).
 * Descendant selectors (specificity 0,2,0+) win over its own single-class utilities without
 * having to fork every element renderer. Semantic tokens only; long unbroken
 * tokens wrap instead of widening the viewport. Tables draw their own
 * frame (`ChatTable`), so nothing here styles them.
 */
const PROSE = [
    // 16px between blocks; a heading takes 24px above it and 8px under it.
    "w-full min-w-0 space-y-4 overflow-clip [overflow-clip-margin:2px] wrap-anywhere",
    "[&_a:not([data-entity-chip])]:text-link [&_a:not([data-entity-chip])]:font-medium [&_a:not([data-entity-chip])]:underline [&_a:not([data-entity-chip])]:decoration-current [&_a:not([data-entity-chip])]:decoration-1 [&_a:not([data-entity-chip])]:underline-offset-3",
    "[&_p]:text-foreground",
    // Headings are text styles only, never larger than the page title: h1 and h2 are card-size
    // titles, the rest are section titles. The style carries the weight.
    "[&_:is(h1,h2,h3,h4,h5,h6)]:mt-6 [&_:is(h1,h2,h3,h4,h5,h6)]:mb-2 [&>:is(h1,h2,h3,h4,h5,h6):first-child]:mt-0",
    "[&_:is(h1,h2)]:text-title [&_:is(h3,h4,h5,h6)]:text-subtitle",
    // Lists: our own 5px dot, hung in the indent; a nested list is a ruled block, not more dots.
    "[&_li]:py-0 [&_li+li]:mt-1",
    "[&_ul]:list-none [&_ul]:pl-0 [&_ul>li]:relative [&_ul>li]:pl-4 [&_ul>li]:before:absolute [&_ul>li]:before:left-0.5 [&_ul>li]:before:top-[calc(0.5lh_-_2.5px)] [&_ul>li]:before:size-[5px] [&_ul>li]:before:rounded-round [&_ul>li]:before:bg-foreground [&_ul>li:has(>input)]:pl-0 [&_ul>li:has(>input)]:before:hidden",
    "[&_li_ul]:my-1 [&_li_ul]:border-l [&_li_ul]:border-border-muted [&_li_ul]:pl-3.5 [&_li_ul>li]:pl-0 [&_li_ul>li]:before:hidden",
    // The wrapper clips at the list's edge, so the indent grows with the digits of the last number.
    "[&_ol]:list-outside [&_ol]:pl-5 [&_ol:is([start],[data-digits='2']):not([data-digits='3'])]:pl-7 [&_ol[data-digits='3']]:pl-9 [&_ol>li]:marker:text-muted-foreground",
    "[&_blockquote]:my-0 [&_blockquote]:border-l [&_blockquote]:border-border-muted [&_blockquote]:pl-3 [&_blockquote]:not-italic [&_blockquote]:text-muted-foreground [&_blockquote_p]:text-muted-foreground",
    // A quiet break: the heading after it carries the section.
    "[&_hr]:my-0 [&_hr]:border-transparent",
    // Inline code is only the code font: no fill, no box, the color of the words around it.
    "[&_:not(pre)>code]:rounded-none [&_:not(pre)>code]:border-0 [&_:not(pre)>code]:bg-transparent [&_:not(pre)>code]:p-0 [&_:not(pre)>code]:text-code [&_:not(pre)>code]:leading-none",
    "[&_pre_code]:text-code",
    // A fence is one muted block: no border, no header. Copy sits 8px from the top right corner,
    // on hover or focus (always on touch), and a long line stops 40px before it.
    "[&_[data-streamdown=code-block]]:relative [&_[data-streamdown=code-block]]:mt-0 [&_[data-streamdown=code-block]]:mb-4 [&>[data-streamdown=code-block]:last-child]:mb-0 [&_[data-streamdown=code-block]]:gap-0 [&_[data-streamdown=code-block]]:overflow-hidden [&_[data-streamdown=code-block]]:rounded-lg [&_[data-streamdown=code-block]]:border-0 [&_[data-streamdown=code-block]]:bg-muted [&_[data-streamdown=code-block]]:p-0",
    "[&_li_[data-streamdown=code-block]]:my-2",
    "[&_[data-streamdown=code-block-header]]:hidden",
    // The actions' frame is unlabelled: reach it as the parent of the actions.
    "[&_div:has(>[data-streamdown=code-block-actions])]:absolute [&_div:has(>[data-streamdown=code-block-actions])]:top-2 [&_div:has(>[data-streamdown=code-block-actions])]:right-2 [&_div:has(>[data-streamdown=code-block-actions])]:m-0 [&_div:has(>[data-streamdown=code-block-actions])]:h-6",
    "[&_[data-streamdown=code-block-actions]]:rounded-none [&_[data-streamdown=code-block-actions]]:border-0 [&_[data-streamdown=code-block-actions]]:bg-transparent [&_[data-streamdown=code-block-actions]]:p-0 [&_[data-streamdown=code-block-actions]]:backdrop-blur-none",
    "[&_[data-streamdown=code-block-copy-button]]:flex [&_[data-streamdown=code-block-copy-button]]:size-6 [&_[data-streamdown=code-block-copy-button]]:items-center [&_[data-streamdown=code-block-copy-button]]:justify-center [&_[data-streamdown=code-block-copy-button]]:rounded-sm [&_[data-streamdown=code-block-copy-button]]:bg-muted [&_[data-streamdown=code-block-copy-button]]:p-0 [&_[data-streamdown=code-block-copy-button]]:opacity-0 [&_[data-streamdown=code-block-copy-button]]:transition-opacity [&_[data-streamdown=code-block-copy-button]]:duration-[var(--duration-fast)] [&_[data-streamdown=code-block-copy-button]]:hover:bg-accent [&_[data-streamdown=code-block-copy-button]]:focus-ring",
    "[&_[data-streamdown=code-block]:is(:hover,:focus-within)_[data-streamdown=code-block-copy-button]]:opacity-100 [@media(hover:none)]:[&_[data-streamdown=code-block-copy-button]]:opacity-100",
    // Streamdown guesses 200px for a block it has not drawn yet, so each new one made the chat jump.
    "[&_[data-streamdown=code-block]]:[content-visibility:visible]!",
    "[&_[data-streamdown=code-block-body]]:mr-10 [&_[data-streamdown=code-block-body]]:rounded-none [&_[data-streamdown=code-block-body]]:border-0 [&_[data-streamdown=code-block-body]]:bg-transparent [&_[data-streamdown=code-block-body]]:py-3 [&_[data-streamdown=code-block-body]]:pr-0 [&_[data-streamdown=code-block-body]]:pl-3 [&_[data-streamdown=code-block-body]]:text-code",
].join(" ")

/** A message on the phone scale: 16px on a 24px line, whichever body size it has elsewhere. */
export const PHONE_MESSAGE = [
    "in-data-[phone-scale]:[--text-body:16px] in-data-[phone-scale]:[--text-body--line-height:24px]",
    "in-data-[phone-scale]:[--text-body-sm:16px] in-data-[phone-scale]:[--text-body-sm--line-height:24px]",
].join(" ")

const PHONE_PROSE = [
    PHONE_MESSAGE,
    // Headings stay a step above the 16px around them.
    "in-data-[phone-scale]:[&_:is(h1,h2,h3)]:text-heading! in-data-[phone-scale]:[&_:is(h4,h5,h6)]:text-title!",
    "in-data-[phone-scale]:[&_ol]:pl-5.5 in-data-[phone-scale]:[&_ol:is([start],[data-digits='2']):not([data-digits='3'])]:pl-8 in-data-[phone-scale]:[&_ol[data-digits='3']]:pl-10.5",
    // The icon of a name in a sentence comes down to the middle of the 16px words.
    "in-data-[phone-scale]:[&_.decoration-dotted>span:first-child]:[translate:0_0.9px]",
].join(" ")

// The size stands on every element whose own Streamdown size would win.
const BODY = "text-body [&_p]:text-body [&_li]:text-body [&_blockquote]:text-body"

export const CHAT_PROSE = `${PROSE} ${PHONE_PROSE} ${BODY}`

/** The prose in a step's card: a detail, so it keeps its 13px on the phone scale. */
export const STEP_PROSE = `${PROSE} ${BODY} in-data-[phone-scale]:[--text-body:13px]`

/** The prose of a chat in a side pane (`TranscriptHost.compact`): 13px, and 16px on a phone. */
export const CHAT_PROSE_COMPACT = `${PROSE} ${PHONE_PROSE} text-body-sm [&_p]:text-body-sm [&_li]:text-body-sm [&_blockquote]:text-body-sm`
