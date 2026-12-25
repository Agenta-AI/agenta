/**
 * The sections of the Agent tab, one group each and one order in every host. On a phone they are
 * one list of rows, and a row opens its section as a screen of its own.
 */
import {useState, type AnimationEvent, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import agentTemplateCatalog from "@agenta/i18n/catalogs/entityUi.agentTemplate"
import {
    EmptyBlock,
    GroupLabel,
    IconTile,
    ListGroup,
    ListRow,
    PART,
    type GroupLabelAction,
    type GroupLabelProps,
} from "@agenta/ui/composed"
import {PaneFooter} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/styles"
import {Button, DropdownMenu, DropdownMenuContent, DropdownMenuTrigger} from "@agenta/ui/ui"
import {viewEnterClass, type ViewDirection} from "@agenta/ui/view-stack"
import {PlusIcon, SlidersHorizontalIcon} from "@phosphor-icons/react"

import {usePhoneSections, type PhoneSectionsApi} from "./phoneSections"
import type {AgentTemplateSectionDescriptor, SectionAdd} from "./sections/types"

export interface AgentTemplateSectionListProps {
    sections: AgentTemplateSectionDescriptor[]
}

export const AgentTemplateSectionList = ({sections}: AgentTemplateSectionListProps) => {
    const t = useT(agentTemplateCatalog)
    const phoneSections = usePhoneSections()
    if (sections.length === 0)
        return (
            <EmptyBlock
                icon={<SlidersHorizontalIcon />}
                title={t("entityUi.agentTemplate.noSettings")}
                description={t("entityUi.agentTemplate.noSettingsBody")}
            />
        )
    if (phoneSections) return <PhoneSections sections={sections} phoneSections={phoneSections} />
    return (
        <div className="flex min-w-0 flex-col gap-4">
            {sections.map((section) => (
                <SectionGroup
                    key={section.key}
                    section={section}
                    label={{
                        children: section.title,
                        // Model and Advanced carry it on their one row.
                        badge: section.onOpen ? undefined : section.badge,
                        action: section.add ? labelAction(section.add) : undefined,
                    }}
                />
            ))}
        </div>
    )
}

const labelAction = (add: SectionAdd): GroupLabelAction => {
    const {label, disabledReason} = add
    switch (add.kind) {
        case "action":
            return {kind: "add", label, disabledReason, onSelect: add.onSelect}
        case "menu":
            return {kind: "add-menu", label, disabledReason, children: add.children}
    }
}

/** With a label in a pane; a phone's section screen names the group for assistive tech only. */
const SectionGroup = ({
    section,
    label,
}: {
    section: AgentTemplateSectionDescriptor
    label?: Omit<GroupLabelProps, "id">
}) => {
    const {key, title, lines, foldKey, notice, content} = section
    const name = label ? {label} : {"aria-label": title}
    // A label with nothing under it (a read-only section with no entries).
    if (content === null)
        return label ? (
            <div data-config-section={key}>
                <GroupLabel {...label} />
            </div>
        ) : null
    return (
        <div className="flex min-w-0 flex-col gap-2">
            {label ? notice : null}
            <ListGroup {...name} lines={lines} foldKey={foldKey} section={key}>
                {content}
            </ListGroup>
        </div>
    )
}

const PhoneSections = ({
    sections,
    phoneSections,
}: {
    sections: AgentTemplateSectionDescriptor[]
    phoneSections: PhoneSectionsApi
}) => {
    const t = useT(agentTemplateCatalog)
    const shown = sections.find(
        (s) => s.key === phoneSections.shownKey && !s.onOpen && s.content !== null,
    )
    const shownKey = shown?.key ?? null
    const [last, setLast] = useState<{key: string | null; dir: ViewDirection | null}>({
        key: shownKey,
        dir: null,
    })
    let dir = last.dir
    if (last.key !== shownKey) {
        dir = shownKey ? "forward" : "back"
        setLast({key: shownKey, dir})
    }
    const motion = {
        className: cn("flex min-w-0 flex-col gap-4", viewEnterClass(dir)),
        // Played once: a view that closes over the screen later must not play it again.
        onAnimationEnd: (event: AnimationEvent<HTMLDivElement>) => {
            if (event.target === event.currentTarget) setLast((prev) => ({...prev, dir: null}))
        },
    }
    if (shown)
        return (
            <div {...motion}>
                <SectionGroup section={shown} />
                {shown.add ? <PhoneAdd add={shown.add} notice={shown.notice} /> : shown.notice}
            </div>
        )
    return (
        <div {...motion} data-testid="phone-section-list">
            <ListGroup aria-label={t("entityUi.agentTemplate.sections")} lines={2}>
                {sections.map((s) => (
                    // `data-config-section`: a tap on a section that the builder changed clears its mark.
                    <div
                        key={s.key}
                        data-group-row=""
                        data-config-section={s.key}
                        className="min-w-0 border-0"
                    >
                        <ListRow
                            mark={<IconTile>{s.icon}</IconTile>}
                            title={s.title}
                            meta={s.phoneSummary}
                            end={s.badge ? {kind: "badge", badge: s.badge} : undefined}
                            // Null content has no screen to show (a read-only section, empty).
                            onOpen={
                                s.onOpen ??
                                (s.content === null
                                    ? undefined
                                    : () => phoneSections.show(s.key, s.title))
                            }
                        />
                    </div>
                ))}
            </ListGroup>
        </div>
    )
}

const PHONE_ADD_CLASS = cn("gap-2", PART.touch)

/** The section's "+" as the one button at the foot of its phone screen. */
const PhoneAdd = ({add, notice}: {add: SectionAdd; notice?: ReactNode}) => {
    const disabled = Boolean(add.disabledReason)
    const label = (
        <>
            <PlusIcon aria-hidden />
            {add.label}
        </>
    )
    return (
        <PaneFooter
            notice={
                notice ??
                (add.disabledReason ? (
                    <span className="text-meta text-muted-foreground">{add.disabledReason}</span>
                ) : undefined)
            }
        >
            {add.kind === "action" ? (
                <Button disabled={disabled} onClick={add.onSelect} className={PHONE_ADD_CLASS}>
                    {label}
                </Button>
            ) : (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild disabled={disabled}>
                        <Button className={PHONE_ADD_CLASS}>{label}</Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="center">{add.children}</DropdownMenuContent>
                </DropdownMenu>
            )}
        </PaneFooter>
    )
}
