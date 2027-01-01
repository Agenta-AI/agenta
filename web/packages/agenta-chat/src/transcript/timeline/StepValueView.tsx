import type {ReactNode} from "react"

import {useIntegrationIdentity} from "@agenta/entity-ui/clientTools"
import {IntegrationTile} from "@agenta/entity-ui/clientTools"
import {formatDate, formatList, useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import valueViewCatalog from "@agenta/i18n/catalogs/chat.valueView"
import {cn} from "@agenta/ui/ui"

import {STEP_PROSE} from "../../assets/chatProse"
import ChatMarkdown from "../../components/ChatMarkdown"
import {
    readNamedValue,
    readStepItem,
    readStepValue,
    type StepField,
    type StepItem,
    type StepItemStatus,
} from "../../model"

import {StepLevel, StepRows, type StepRow} from "./StepRows"

/** A list of words longer than this names its first three and counts the rest. */
const WORDS_SHOWN = 5
const WORDS_NAMED = 3

/** `[notes.md](drives/notes.md)` is a path in the agent's sandbox: only its words say something. */
const withoutFileLinks = (text: string): string =>
    text.replace(/(?<!!)\[([^\]\n]+)\]\((?!https?:|mailto:)[^)\s]+\)/g, "$1")

// The card is the code's box: its fences sit flush, with no fill, room for a button or side scroll.
const CARD_PROSE = [
    "space-y-2 text-body-sm [&_:is(h1,h2,h3,h4,h5,h6)]:mb-1 [&_:is(h1,h2,h3,h4,h5,h6)]:mt-3 [&_:is(h1,h2,h3,h4,h5,h6)]:text-label in-data-[phone-scale]:[--text-label:13px]",
    // The attribute twice outweighs STEP_PROSE's own fence rules.
    "[&_[data-streamdown=code-block][data-streamdown]]:bg-transparent",
    "[&_[data-streamdown=code-block][data-streamdown]]:mb-0",
    "[&_[data-streamdown=code-block-body][data-streamdown]]:m-0",
    "[&_[data-streamdown=code-block-body][data-streamdown]]:p-0",
    "[&_[data-streamdown=code-block-body][data-streamdown]_pre]:overflow-visible",
    "[&_[data-streamdown=code-block-body][data-streamdown]_pre]:whitespace-pre-wrap",
    "[&_[data-streamdown=code-block-body][data-streamdown]_pre]:[overflow-wrap:anywhere]",
].join(" ")

/** Text of more than one line. It scrolls inside its own 160px, like code. */
const LongText = ({text, markdown}: {text: string; markdown: boolean}) => (
    <div
        tabIndex={0}
        className={cn(
            "focus-ring-inset max-h-40 min-w-0 overflow-auto overscroll-contain rounded-sm [overflow-wrap:anywhere]",
            !markdown && "whitespace-pre-wrap",
        )}
    >
        {markdown ? (
            // A heading of a result is no heading of the chat.
            // The card copies the value, so a fence has no Copy, no box of its own, and wraps.
            <ChatMarkdown
                content={withoutFileLinks(text)}
                baseClassName={STEP_PROSE}
                className={CARD_PROSE}
                codeControls={false}
            />
        ) : (
            text
        )}
    </div>
)

const StatusWords = ({status}: {status: StepItemStatus}) => {
    const t = useT(chatActivityCatalog)
    const needsYou = status.kind === "reconnect" || (status.kind === "words" && status.needsYou)
    const words = () => {
        switch (status.kind) {
            case "connected":
                return t("chat.activity.connected")
            case "reconnect":
                return t("chat.activity.needsReconnecting")
            case "words":
                return status.words
            default: {
                const unreachable: never = status
                return unreachable
            }
        }
    }
    return <span className={cn(!needsYou && "text-muted-foreground")}>{words()}</span>
}

const AppItemName = ({name, app}: {name: string; app: string}) => {
    const {label, logo} = useIntegrationIdentity(app)
    return (
        <span className="flex min-w-0 items-center gap-2">
            <IntegrationTile label={label} logo={logo} size={16} />
            {/* A connection is called by its key until someone names it. */}
            <span className="min-w-0 truncate">{name === app ? label : name}</span>
        </span>
    )
}

const itemRow = ({name, app, status}: StepItem, at: number): StepRow => ({
    key: String(at),
    name: (
        <span className="block min-w-0 truncate text-foreground" title={name}>
            {app ? <AppItemName name={name} app={app} /> : name}
        </span>
    ),
    ...(status ? {value: <StatusWords status={status} />} : {}),
})

export const fieldRow = ({key, label, value}: StepField): StepRow => ({
    key,
    name: (
        <span className="block truncate" title={label}>
            {label}
        </span>
    ),
    value: <StepValueView value={value} />,
})

/** The rows of a result that fills the card: its items, its fields, or its text. */
export const valueRows = (value: unknown): {rows: StepRow[]; long: boolean} => {
    const read = readStepValue(value)
    switch (read.kind) {
        case "none":
            return {rows: [], long: false}
        case "items":
            return {
                rows: read.items.map((item, at) => itemRow(readStepItem(item), at)),
                long: true,
            }
        case "words":
            return {
                rows: read.words.map((word, at) => ({key: String(at), value: word})),
                long: true,
            }
        case "record":
            return {rows: read.fields.map(fieldRow), long: false}
        default:
            return {rows: [{key: "value", value: <StepValueView value={value} />}], long: false}
    }
}

/** One value next to its name. A nested one opens under itself. */
export const StepValueView = ({value}: {value: unknown}): ReactNode => {
    const t = useT(chatActivityCatalog, valueViewCatalog)
    const read = readNamedValue(value)
    switch (read.kind) {
        case "none":
            return null
        case "text":
            return read.text
        case "long":
            return <LongText text={read.text} markdown={read.markdown} />
        case "flag":
            return t(read.on ? "chat.valueView.valueTrue" : "chat.valueView.valueFalse")
        case "link":
            return (
                <a
                    href={read.url}
                    target="_blank"
                    rel="noreferrer"
                    className="focus-ring break-all rounded-sm text-foreground underline underline-offset-2"
                >
                    {read.url}
                </a>
            )
        case "date":
            return formatDate(
                read.at,
                read.hasTime
                    ? {dateStyle: "medium", timeStyle: "short"}
                    : {dateStyle: "medium", timeZone: "UTC"},
            )
        case "words": {
            const {words} = read
            if (words.length <= WORDS_SHOWN) return words.join(", ")
            const rest = t("chat.activity.moreWords", {count: words.length - WORDS_NAMED})
            return formatList([...words.slice(0, WORDS_NAMED), rest], {
                type: "conjunction",
                style: "long",
            })
        }
        case "items":
            return (
                <StepLevel label={t("chat.valueView.items", {count: read.items.length})}>
                    {() => <StepRows {...valueRows(read.items)} />}
                </StepLevel>
            )
        case "record": {
            const {name, rest} = read
            if (name !== null && !rest.length) return name
            const label = name ?? t("chat.valueView.fields", {count: rest.length})
            return (
                <StepLevel label={label}>{() => <StepRows rows={rest.map(fieldRow)} />}</StepLevel>
            )
        }
        default: {
            const unreachable: never = read
            return unreachable
        }
    }
}
