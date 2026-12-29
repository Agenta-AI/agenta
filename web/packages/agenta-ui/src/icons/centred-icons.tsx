import {forwardRef, type CSSProperties} from "react"

import {
    BookOpenIcon as BookOpen,
    CaretDownIcon as CaretDown,
    CaretLeftIcon as CaretLeft,
    CaretRightIcon as CaretRight,
    CheckIcon as Check,
    FolderSimpleIcon as FolderSimple,
    KeyIcon as Key,
    MonitorIcon as Monitor,
    PencilSimpleIcon as PencilSimple,
    PushPinIcon as PushPin,
    PushPinSlashIcon as PushPinSlash,
    TrashIcon as Trash,
    UserIcon as User,
    type Icon,
} from "@phosphor-icons/react"

/** The glyph moved so that what the eye sees, not its box, is in the middle. */
const centred = (Glyph: Icon, translate: NonNullable<CSSProperties["translate"]>): Icon => {
    const Centred: Icon = forwardRef((props, ref) => (
        <Glyph ref={ref} {...props} style={{translate, ...props.style}} />
    ))
    Centred.displayName = Glyph.displayName
    return Centred
}

/*
 * Phosphor glyphs whose outline and stroke weight are both off to the same side of their box.
 * A glyph whose outline and weight disagree (house, robot, envelope) stays as it is: any move
 * trades one error for the other. The values are percent of the icon, so one fits 12, 14 and
 * 16px. They are physical on purpose: these glyphs do not mirror in a right-to-left language.
 */

/** Weight 0.5px high from the lid, body 0.25px low, at 16px: half way. */
export const TrashIcon = centred(Trash, "0 1.6%")
/** The head points up and right, 0.35 to 0.5px at 16px. */
export const PushPinIcon = centred(PushPin, "-2.5% 2.5%")
export const PushPinSlashIcon = centred(PushPinSlash, "-2.5% 2.5%")
/** 0.2px up and right at 16px. */
export const PencilSimpleIcon = centred(PencilSimple, "-1.3% 1.3%")
export const KeyIcon = centred(Key, "-1.3% 1.3%")
/** 0.2px high at 16px. */
export const UserIcon = centred(User, "0 1.3%")
/** 0.25px right and 0.5px low at 16px. */
export const CheckIcon = centred(Check, "-1.6% -3.2%")
/** The spine hangs 0.3px low at 16px. */
export const BookOpenIcon = centred(BookOpen, "0 -2%")
/** 0.25px low at 16px. */
export const FolderSimpleIcon = centred(FolderSimple, "0 -1.6%")
/** The stand hangs 0.25px low at 12px. */
export const MonitorIcon = centred(Monitor, "0 -2%")
/** The point is 0.3px of 12 too far out. */
export const CaretDownIcon = centred(CaretDown, "0 -2.6%")
export const CaretRightIcon = centred(CaretRight, "-2.6% 0")
export const CaretLeftIcon = centred(CaretLeft, "2.6% 0")
