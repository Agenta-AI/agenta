/**
 * Streamdown's built-in classes assume a 14–30px type scale; the app sets its own body scale
 * (text-body at every width).
 * Descendant selectors (specificity 0,2,0+) win over its own single-class utilities without
 * having to fork every element renderer. Semantic tokens only — the `sidebar` role Streamdown
 * reaches for is not part of the generated token bridge, so code chrome is re-surfaced onto
 * `muted`, and long unbroken tokens wrap instead of widening the viewport. Tables draw their own
 * frame (`ChatTable`), so nothing here styles them.
 */
export const CHAT_PROSE = [
    "w-full min-w-0 space-y-3 overflow-hidden wrap-anywhere",
    "[&_a:not([data-entity-chip])]:text-link [&_a:not([data-entity-chip])]:font-medium [&_a:not([data-entity-chip])]:underline",
    "[&_p]:text-foreground",
    // Headings are text styles only, never larger than the page title: h1 and h2 are card-size
    // titles, the rest are section titles. The style carries the weight.
    "[&_:is(h1,h2,h3,h4,h5,h6)]:mt-6 [&_:is(h1,h2,h3,h4,h5,h6)]:mb-2",
    "[&_:is(h1,h2)]:text-title [&_:is(h3,h4,h5,h6)]:text-subtitle",
    // Lists: our own 5px dot, hung in the indent; a nested list is a ruled block, not more dots.
    "[&_:is(ul,ol)]:my-1 [&_li]:py-0.5",
    "[&_ul]:list-none [&_ul]:pl-0 [&_ul>li]:relative [&_ul>li]:pl-4 [&_ul>li]:before:absolute [&_ul>li]:before:left-0.5 [&_ul>li]:before:top-[calc(0.125rem_+_0.5lh_-_2.5px)] [&_ul>li]:before:size-[5px] [&_ul>li]:before:rounded-round [&_ul>li]:before:bg-foreground [&_ul>li:has(>input)]:pl-0 [&_ul>li:has(>input)]:before:hidden",
    "[&_li_ul]:my-1 [&_li_ul]:border-l [&_li_ul]:border-border-muted [&_li_ul]:pl-3.5 [&_li_ul>li]:pl-0 [&_li_ul>li]:before:hidden",
    "[&_ol]:list-outside [&_ol]:pl-5 [&_ol>li]:marker:text-muted-foreground",
    "[&_blockquote]:my-2 [&_blockquote]:border-l [&_blockquote]:border-border-muted [&_blockquote]:pl-3 [&_blockquote]:not-italic [&_blockquote]:text-muted-foreground [&_blockquote_p]:text-muted-foreground",
    // A quiet break: the heading after it carries the section.
    "[&_hr]:my-3 [&_hr]:border-transparent",
    "[&_:not(pre)>code]:rounded-sm [&_:not(pre)>code]:border-0 [&_:not(pre)>code]:bg-secondary [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-px [&_:not(pre)>code]:text-code-sm",
    "[&_pre_code]:text-code",
    // A fence as one bordered box: a muted header with the label and Copy, the code on
    // background. Streamdown ships three borders for one block.
    "[&_[data-streamdown=code-block]]:my-2 [&_[data-streamdown=code-block]]:gap-0 [&_[data-streamdown=code-block]]:overflow-hidden [&_[data-streamdown=code-block]]:rounded-md [&_[data-streamdown=code-block]]:border-border-muted [&_[data-streamdown=code-block]]:bg-background [&_[data-streamdown=code-block]]:p-0",
    "[&_[data-streamdown=code-block-header]]:h-7 [&_[data-streamdown=code-block-header]]:border-b [&_[data-streamdown=code-block-header]]:border-border-muted [&_[data-streamdown=code-block-header]]:bg-muted [&_[data-streamdown=code-block-header]]:px-3 [&_[data-streamdown=code-block-header]]:text-caption [&_[data-streamdown=code-block-header]_span]:ml-0",
    // A fence with no language names itself "text", so the header label is never blank.
    "[&_[data-streamdown=code-block-header][data-language='']_span]:after:content-['text']",
    // The actions' sticky frame is unlabelled: reach it as the header's sibling.
    "[&_[data-streamdown=code-block-header]+div]:-mt-7 [&_[data-streamdown=code-block-header]+div]:h-7 [&_[data-streamdown=code-block-header]+div]:top-0 [&_[data-streamdown=code-block-header]+div]:pr-1.5",
    "[&_[data-streamdown=code-block-actions]]:rounded-none [&_[data-streamdown=code-block-actions]]:border-0 [&_[data-streamdown=code-block-actions]]:bg-transparent [&_[data-streamdown=code-block-actions]]:p-0 [&_[data-streamdown=code-block-actions]]:backdrop-blur-none",
    "[&_[data-streamdown=code-block-copy-button]]:flex [&_[data-streamdown=code-block-copy-button]]:size-6 [&_[data-streamdown=code-block-copy-button]]:items-center [&_[data-streamdown=code-block-copy-button]]:justify-center [&_[data-streamdown=code-block-copy-button]]:rounded-sm [&_[data-streamdown=code-block-copy-button]]:p-0 [&_[data-streamdown=code-block-copy-button]]:hover:bg-accent",
    "[&_[data-streamdown=code-block-body]]:rounded-none [&_[data-streamdown=code-block-body]]:border-0 [&_[data-streamdown=code-block-body]]:bg-transparent [&_[data-streamdown=code-block-body]]:px-3 [&_[data-streamdown=code-block-body]]:py-2.5 [&_[data-streamdown=code-block-body]]:text-code",
    // `text-body` on every element whose own Streamdown size would win.
    "text-body [&_p]:text-body [&_li]:text-body [&_blockquote]:text-body",
].join(" ")
