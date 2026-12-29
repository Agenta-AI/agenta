/** How far down a scroll box its stuck sticky heads (`[data-scroll-head]`) reach; the top fade starts there. */
export function stuckHeadInset(box: HTMLElement, extraSelector?: string): number {
    if (box.scrollTop <= 0) return 0
    const selector = extraSelector ? `[data-scroll-head], ${extraSelector}` : "[data-scroll-head]"
    const boxTop = box.getBoundingClientRect().top + box.clientTop
    let inset = 0
    for (const head of Array.from(box.querySelectorAll<HTMLElement>(selector))) {
        const offset = parseFloat(getComputedStyle(head).top) || 0
        const rect = head.getBoundingClientRect()
        if (rect.top - boxTop > offset + 0.5) continue
        inset = Math.max(inset, rect.bottom - boxTop)
    }
    return Math.max(0, Math.round(inset))
}
