import {forwardRef, type CSSProperties} from "react"

import {
    ArrowClockwiseIcon as ArrowClockwise,
    BookOpenIcon as BookOpen,
    CaretDownIcon as CaretDown,
    CaretLeftIcon as CaretLeft,
    CaretRightIcon as CaretRight,
    CaretUpIcon as CaretUp,
    CheckIcon as Check,
    CodeBlockIcon as CodeBlock,
    DownloadSimpleIcon as DownloadSimple,
    FolderSimpleIcon as FolderSimple,
    FunnelIcon as Funnel,
    GraphIcon as Graph,
    HammerIcon as Hammer,
    KeyIcon as Key,
    ListNumbersIcon as ListNumbers,
    MagnifyingGlassIcon as MagnifyingGlass,
    MonitorIcon as Monitor,
    PaperPlaneTiltIcon as PaperPlaneTilt,
    PencilSimpleIcon as PencilSimple,
    PhoneIcon as Phone,
    PushPinIcon as PushPin,
    PushPinSlashIcon as PushPinSlash,
    QuotesIcon as Quotes,
    RobotIcon as Robot,
    SlidersHorizontalIcon as SlidersHorizontal,
    StarIcon as Star,
    TextAaIcon as TextAa,
    TextBIcon as TextB,
    TextHOneIcon as TextHOne,
    TextHThreeIcon as TextHThree,
    TextHTwoIcon as TextHTwo,
    TrashIcon as Trash,
    UploadSimpleIcon as UploadSimple,
    UserIcon as User,
    UserListIcon as UserList,
    VaultIcon as Vault,
    WarningIcon as Warning,
    WrenchIcon as Wrench,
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

/** The arrow head stands out at the right, 0.45px at 14px. */
export const ArrowClockwiseIcon = centred(ArrowClockwise, "-3.1% 0")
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
/** The point is 0.3px of 14 too far out. */
export const CaretUpIcon = centred(CaretUp, "0 2.2%")
/** The tray hangs under a long arrow: 0.45px high at 14px. */
export const DownloadSimpleIcon = centred(DownloadSimple, "0 3.1%")
export const UploadSimpleIcon = centred(UploadSimple, "0 3.1%")
/** 0.45px low at 14px. */
export const FunnelIcon = centred(Funnel, "0 -3.1%")
/** More nodes at the right and the foot: 0.4px and 0.3px at 14px. */
export const GraphIcon = centred(Graph, "-2.85% -2.15%")
/** The head is up and right, 0.65px high at 14px. */
export const HammerIcon = centred(Hammer, "-1.65% 4.6%")
/** 0.25px high at 16px. */
export const ListNumbersIcon = centred(ListNumbers, "0 1.55%")
/** The lens is up and left of the handle, 0.25px at 14px. */
export const MagnifyingGlassIcon = centred(MagnifyingGlass, "1.75% 1.75%")
/** The nose points up and right, 0.45px at 14px. */
export const PaperPlaneTiltIcon = centred(PaperPlaneTilt, "-3.2% 3.2%")
/** The weight is down and left, 0.6px at 14px. */
export const PhoneIcon = centred(Phone, "4.1% -4.1%")
/** 0.25px low at 16px. */
export const QuotesIcon = centred(Quotes, "0 -1.55%")
/** The body hangs 0.45px low under the antenna at 14px. */
export const RobotIcon = centred(Robot, "0 -3.1%")
/** 0.15px right at 16px. */
export const SlidersHorizontalIcon = centred(SlidersHorizontal, "-0.95% 0")
/** 0.2px high at 14px. */
export const StarIcon = centred(Star, "0 1.55%")
/** 0.25px up and left at 16px. */
export const TextAaIcon = centred(TextAa, "1.55% 1.55%")
/** The bowls are at the right: 0.75px at 16px. */
export const TextBIcon = centred(TextB, "-4.7% 1.55%")
/** The digit hangs low at the right. */
export const TextHOneIcon = centred(TextHOne, "-1.55% -1.55%")
export const TextHTwoIcon = centred(TextHTwo, "-4.7% -1.55%")
export const TextHThreeIcon = centred(TextHThree, "-4.7% -1.55%")
/** The brackets stand out at the top left: 0.5px at 16px. */
export const CodeBlockIcon = centred(CodeBlock, "3.1% 3.1%")
/** The lines are at the right of the person, 0.25px at 14px. */
export const UserListIcon = centred(UserList, "-1.9% 0")
/** 0.2px high at 14px, over its feet. */
export const VaultIcon = centred(Vault, "0 1.45%")
/** The mass of the triangle is 0.25px high at 16px. */
export const WarningIcon = centred(Warning, "0 1.6%")
/** The jaw is up and right, 0.25px at 14px. */
export const WrenchIcon = centred(Wrench, "-1.8% 1.75%")
