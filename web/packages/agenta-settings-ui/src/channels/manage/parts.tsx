import {useRef, type ReactNode} from "react"

import {
    GroupLabel,
    IconTile,
    ListRow,
    SimpleTooltip,
    type GroupLabelProps,
} from "@agenta/ui/composed"
import {HeightCollapse} from "@agenta/ui/layout"
import {Spinner, Switch} from "@agenta/ui/ui"
import {ChatCircleIcon, HashIcon, UsersThreeIcon} from "@phosphor-icons/react"

import {chatTypeOf} from "../actions"
import type {ChannelPlatform, ChannelSpaceKind} from "../types"

export const placeIcon = (kind: ChannelSpaceKind, platform: ChannelPlatform) => {
    const type = chatTypeOf(kind, platform)
    if (type === "dm") return <ChatCircleIcon />
    return type === "channel" ? <HashIcon /> : <UsersThreeIcon />
}

/** A Slack or Discord channel reads "#support", also when it is stored without the "#". */
export const placeName = (
    platform: ChannelPlatform,
    kind: ChannelSpaceKind,
    name: string,
): string =>
    (platform === "slack" || platform === "discord") && kind === "topic" && !name.startsWith("#")
        ? `#${name}`
        : name

/** A label over something that is not a list: a banner in place of the rows. */
export const LabelledBlock = ({
    label,
    children,
}: {
    label: Omit<GroupLabelProps, "id">
    children: ReactNode
}) => (
    <section className="flex min-w-0 flex-col gap-1.5">
        <GroupLabel {...label} />
        {children}
    </section>
)

/** A banner under the hero: its height grows and folds, and its text stays while it folds. */
export const FoldingBanner = ({children}: {children: ReactNode}) => {
    const last = useRef(children)
    if (children) last.current = children
    return (
        <HeightCollapse open={Boolean(children)} fade contentClassName="pt-4">
            {children || last.current}
        </HeightCollapse>
    )
}

/** One setting that saves at once. The switch keeps its place while a spinner stands before it. */
export const SwitchRow = ({
    icon,
    title,
    help,
    checked,
    saving,
    disabled,
    disabledReason,
    onChange,
    testId,
}: {
    icon: ReactNode
    title: string
    /** The row's tooltip. */
    help?: string
    checked: boolean
    saving: boolean
    disabled: boolean
    disabledReason?: string
    onChange: (next: boolean) => void
    testId: string
}) => (
    <ListRow
        mark={<IconTile>{icon}</IconTile>}
        title={title}
        meta={help}
        end={{
            kind: "control",
            node: (
                <span className="mr-0.5 inline-flex items-center gap-2">
                    {saving ? <Spinner size="small" /> : null}
                    <SimpleTooltip title={disabledReason}>
                        <span className="inline-flex">
                            <Switch
                                size="sm"
                                checked={checked}
                                disabled={disabled || Boolean(disabledReason)}
                                onCheckedChange={onChange}
                                aria-label={title}
                                data-testid={testId}
                            />
                        </span>
                    </SimpleTooltip>
                </span>
            ),
        }}
    />
)
