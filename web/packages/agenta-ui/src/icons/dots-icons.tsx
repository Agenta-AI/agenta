import {forwardRef} from "react"

// eslint-disable-next-line no-restricted-imports -- the one place that draws the raw dots icons
import {DotsThree, DotsThreeVertical, type Icon, type IconProps} from "@phosphor-icons/react"

import {cn} from "../foundation/utils/cn"

// ICON-01 exception. Phosphor's regular dots are 24-unit circles in a 256-unit box, and the
// outline adds only 1.6 units, so at 14px each dot is about 1.4px wide and reads as gray specks.
// Bold draws 32-unit circles, and the 16px box makes each dot about 2.1px wide. The row of dots
// is then as wide as the ink of a 14px icon and much shorter, so it never looks larger than its
// neighbours. Use these components for every three-dot icon; do not import DotsThree directly.
// They are `Icon`s, so they also fit where a Phosphor icon is passed as a value. A `size` or
// `weight` from the caller is ignored on purpose.

/** Three horizontal dots: a "more" menu trigger or an overflow mark. Always bold, 16px. */
export const DotsIcon: Icon = forwardRef<SVGSVGElement, IconProps>(function DotsIcon(
    {className, size: _size, weight: _weight, ...props},
    ref,
) {
    return <DotsThree ref={ref} {...props} weight="bold" className={cn("size-4", className)} />
})

/** Three vertical dots: a row "more" menu trigger. Always bold, 16px. */
export const DotsVerticalIcon: Icon = forwardRef<SVGSVGElement, IconProps>(
    function DotsVerticalIcon({className, size: _size, weight: _weight, ...props}, ref) {
        return (
            <DotsThreeVertical
                ref={ref}
                {...props}
                weight="bold"
                className={cn("size-4", className)}
            />
        )
    },
)
