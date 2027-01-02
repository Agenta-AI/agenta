import type {ComponentType} from "react"

import {IntegrationTile} from "@agenta/entity-ui/clientTools"
import {
    BrainIcon as Brain,
    ChatsIcon as Chats,
    MagicWandIcon as MagicWand,
    MagnifyingGlassIcon as MagnifyingGlass,
    PencilSimpleIcon as PencilSimple,
    RobotIcon as Robot,
    SlidersHorizontalIcon as SlidersHorizontal,
    VaultIcon as Vault,
} from "@agenta/ui/icons"
import {
    ArrowBendDownRight,
    Browser,
    CalendarBlank,
    ChatCircleDots,
    CheckCircle,
    Cube,
    Eye,
    FileText,
    FolderOpen,
    GitCommit,
    Globe,
    HardDrives,
    Hourglass,
    Info,
    Lightning,
    ListChecks,
    Note,
    Package,
    Play,
    Plugs,
    Prohibit,
    Question,
    SealQuestion,
    ShieldCheck,
    StopCircle,
    TerminalWindow,
    type IconProps,
} from "@phosphor-icons/react"

import type {ActivityIcon} from "../../skin/types"

const STEP_GLYPHS = {
    brain: Brain,
    terminal: TerminalWindow,
    "file-read": FileText,
    "file-write": PencilSimple,
    "file-list": FolderOpen,
    "file-search": MagnifyingGlass,
    "web-search": Globe,
    "web-fetch": Browser,
    subtask: Robot,
    agent: Robot,
    "task-list": ListChecks,
    commit: GitCommit,
    config: SlidersHorizontal,
    rename: PencilSimple,
    test: Play,
    schedule: CalendarBlank,
    trigger: Lightning,
    runs: Play,
    annotation: Note,
    deliveries: Package,
    "tool-search": MagicWand,
    connections: Plugs,
    gateway: Plugs,
    mcp: HardDrives,
    platform: Cube,
    ask: Question,
    connect: Plugs,
    secret: Vault,
    "session-start": Chats,
    "session-message": ChatCircleDots,
    "session-read": Eye,
    "session-wait": Hourglass,
    "session-cancel": StopCircle,
} as const satisfies Record<ActivityIcon, ComponentType<IconProps>>

/** What happened to a call, where that is the news: it takes the place of the kind's glyph. */
export type StepVerdict =
    | "needs_approval"
    | "approved"
    | "denied"
    | "answered"
    | "queued"
    | "deferred"
    | "not_shown"
    /** A stop cut the call off. */
    | "stopped"
    | "stopped_unapproved"
    | "stopped_unanswered"
    /** The reader's message cut the call off, or passed over a request. */
    | "interrupted"
    | "skipped"

const VERDICT_GLYPHS = {
    needs_approval: ShieldCheck,
    approved: CheckCircle,
    denied: Prohibit,
    answered: SealQuestion,
    queued: Hourglass,
    deferred: Hourglass,
    not_shown: Info,
    stopped: StopCircle,
    stopped_unapproved: StopCircle,
    stopped_unanswered: StopCircle,
    interrupted: ArrowBendDownRight,
    skipped: Prohibit,
} as const satisfies Record<StepVerdict, ComponentType<IconProps>>

/** The app a step works with: its own logo is the icon. */
export interface StepApp {
    label: string
    logo: string | null
}

export const StepIcon = ({
    icon,
    verdict,
    app,
}: {
    icon: ActivityIcon
    verdict?: StepVerdict | null
    app?: StepApp | null
}) => {
    if (verdict) {
        const Glyph = VERDICT_GLYPHS[verdict]
        return <Glyph />
    }
    if (app) return <IntegrationTile label={app.label} logo={app.logo} size={16} />
    const Glyph = STEP_GLYPHS[icon]
    return <Glyph />
}
