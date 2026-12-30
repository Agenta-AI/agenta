import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import channelsAdvancedCatalog from "@agenta/i18n/catalogs/channels.advanced"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {
    Banner,
    ChoiceSwitch,
    EmptyRow,
    ListGroup,
    ListRow,
    ListRowSkeleton,
    LoadErrorBanner,
    LoadingButton,
} from "@agenta/ui/composed"
import {HeightCollapse} from "@agenta/ui/layout"
import {Button, Field} from "@agenta/ui/ui"
import {ListChecksIcon} from "@phosphor-icons/react"

type Choice = "all" | "only"

export interface PlaceChoiceProps {
    title: string
    help?: string
    /** The icon of a place: a hash, or people. */
    icon: ReactNode
    all: {label: string; note: string}
    onlyNote: string
    /** What is saved: null for every place, else the ids of the checked ones. */
    stored: string[] | null
    /** Null while the places load. */
    places: readonly {id: string; name: string}[] | null
    placesFailure?: {text: string; retrying: boolean; onRetry: () => void}
    /** The bot is in no place yet. */
    emptyText: string
    /** What it means that none is checked. */
    noneText: string
    hint?: string
    /** This choice is being written. */
    saving: boolean
    /** Another setting of the same rule set is being written. */
    disabled?: boolean
    /** False when it was refused; the choice goes back to `stored`. */
    onSave: (next: string[] | null) => Promise<boolean>
    testId: string
}

/** Every place the bot is in, or only the checked ones. "All" saves at once; a checklist has Save. */
export const PlaceChoice = ({
    title,
    help,
    icon,
    all,
    onlyNote,
    stored,
    places,
    placesFailure,
    emptyText,
    noneText,
    hint,
    saving,
    disabled = false,
    onSave,
    testId,
}: PlaceChoiceProps) => {
    const t = useT(channelsAdvancedCatalog, commonCatalog)
    const [choice, setChoice] = useState<Choice>(stored === null ? "all" : "only")
    const [draft, setDraft] = useState<string[]>(stored ?? [])
    const reset = () => {
        setChoice(stored === null ? "all" : "only")
        setDraft(stored ?? [])
    }
    // Follows what is saved.
    const storedKey = stored === null ? "all" : stored.join(",")
    const [seenKey, setSeenKey] = useState(storedKey)
    if (storedKey !== seenKey) {
        setSeenKey(storedKey)
        reset()
    }
    const off = saving || disabled
    const changed =
        stored === null ||
        stored.length !== draft.length ||
        stored.some((id) => !draft.includes(id))

    const save = async (next: string[] | null) => {
        if (!(await onSave(next))) reset()
    }
    const choose = (next: Choice) => {
        setChoice(next)
        setDraft(stored ?? [])
        if (next === "all" && stored !== null) void save(null)
    }

    const list = placesFailure ? (
        <LoadErrorBanner
            tone="warning"
            text={placesFailure.text}
            onRetry={placesFailure.onRetry}
            retrying={placesFailure.retrying}
        />
    ) : (
        <ListGroup aria-label={title} foldKey={places ? "rows" : "loading"}>
            {!places ? (
                [0, 1].map((index) => <ListRowSkeleton key={`loading-${index}`} index={index} />)
            ) : places.length ? (
                places.map((place) => (
                    <ListRow
                        key={place.id}
                        title={place.name}
                        tooltip={place.name}
                        checkbox={{
                            checked: draft.includes(place.id),
                            onChange: (next) =>
                                setDraft((ids) =>
                                    next ? [...ids, place.id] : ids.filter((id) => id !== place.id),
                                ),
                        }}
                        disabledReason={off ? t("common.saving") : undefined}
                    />
                ))
            ) : (
                <EmptyRow key="empty" icon={icon}>
                    {emptyText}
                </EmptyRow>
            )}
        </ListGroup>
    )

    return (
        <div className="flex min-w-0 flex-col" data-testid={testId}>
            <Field label={title} tooltip={help}>
                <ChoiceSwitch
                    aria-label={title}
                    stacked="auto"
                    value={choice}
                    onChange={choose}
                    saving={off}
                    choices={[
                        {value: "all", icon, label: all.label, note: all.note},
                        {
                            value: "only",
                            icon: <ListChecksIcon />,
                            label: t("channels.advanced.onlyThese"),
                            note: onlyNote,
                        },
                    ]}
                />
            </Field>
            <HeightCollapse
                open={choice === "only"}
                lazy
                fade
                contentClassName="flex min-w-0 flex-col gap-4 pt-4"
            >
                {list}
                {draft.length === 0 ? (
                    <Banner tone="warning">{noneText}</Banner>
                ) : hint ? (
                    <p className="m-0 text-meta text-muted-foreground">{hint}</p>
                ) : null}
                <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" disabled={off || !changed} onClick={reset}>
                        {t("common.cancel")}
                    </Button>
                    <LoadingButton
                        size="sm"
                        loading={saving}
                        disabled={(disabled && !saving) || !changed}
                        onClick={() => void save(draft)}
                        data-testid={`${testId}-save`}
                    >
                        {t("common.save")}
                    </LoadingButton>
                </div>
            </HeightCollapse>
        </div>
    )
}
