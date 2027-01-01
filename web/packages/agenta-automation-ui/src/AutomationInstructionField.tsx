import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {
    addsEventText,
    eventFieldsFromSchema,
    FALLBACK_MESSAGE_SHAPE,
    getScheduleMessage,
    latestDeliveryEvent,
    misplacedMessageShape,
    parseMessageTemplate,
    remapMessageShape,
    remapMessageTemplate,
    renderMessagePreview,
    templateSelectors,
    useTriggerConnectionsQuery,
    useTriggerEvent,
    type EventField,
} from "@agenta/entities/gatewayTrigger"
import {extractInputPortsFromSchema} from "@agenta/entities/runnable"
import {workflowLatestRevisionQueryAtomFamily} from "@agenta/entities/workflow"
import {
    EventFieldTags,
    EventMessageComposer,
    MessageComposer,
} from "@agenta/entity-ui/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import triggerScheduleCatalog from "@agenta/i18n/catalogs/entityUi.triggerSchedule"
import triggerSharedCatalog from "@agenta/i18n/catalogs/entityUi.triggerShared"
import {IconTile, ListGroup, ListRow} from "@agenta/ui/composed"
import {CaretDownIcon} from "@agenta/ui/icons"
import {Checkbox, cn} from "@agenta/ui/ui"
import {Eye} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {AutomationField} from "./AutomationField"
import type {Automation, AutomationKind} from "./automationModel"
import {useRecentAutomationRuns} from "./useAutomationRuns"

/**
 * What the agent is told on every run — the shared `MessageComposer`, over `data.inputs_fields`.
 *
 * Controlled by the host, with no draft of its own: both screens that mount it already hold the
 * unsaved config, and a second copy here is how a Discard leaves the old text sitting in the box.
 * Typing costs nothing now — the host holds it in memory until Save.
 *
 * The composer maps the message onto whichever input the bound agent takes, read off the agent's
 * LATEST REVISION rather than off the artifact: only a revision carries `flags.is_chat` and the
 * input schema, so a screen that knows the agent only from a list would otherwise see neither and
 * write a chat agent's instruction under "message", which the runner never reads. The field does
 * not wait for the revision — it lets the reader type and migrates the key when the shape lands.
 *
 * An event automation gets the pill composer, the event's field tags, the include-event
 * checkbox and a preview of what the agent gets, filled from the newest recorded event.
 */
export const AutomationInstructionField = ({
    agentId,
    inputsFields,
    onCommit,
    kind,
    connectionId,
    eventKey,
    includeEvent,
    onChangeIncludeEvent,
    automation,
}: {
    agentId: string | null
    inputsFields: unknown
    onCommit: (next: Record<string, unknown>) => void
    kind: AutomationKind
    /** Event automations only — where the catalog event is looked up. */
    connectionId: string | null
    eventKey: string | null
    includeEvent: boolean
    onChangeIncludeEvent: (next: boolean) => void
    /** The saved automation whose deliveries fill the preview; null on a new automation. */
    automation: Automation | null
}) => {
    const t = useT(automationsEditorCatalog, triggerScheduleCatalog, triggerSharedCatalog)
    const isEvent = kind === "event"
    const inputsText = useMemo(() => JSON.stringify(inputsFields ?? {}, null, 2), [inputsFields])

    const latest = useAtomValue(workflowLatestRevisionQueryAtomFamily(agentId ?? ""))
    const revision = latest.data ?? null

    // Which input the message lands on. The stored shape wins inside the composer's own
    // getter/setter; this only decides where a message goes when there is nothing stored yet.
    // Same two checks the workflow molecule makes, against the revision we just resolved: the
    // flag first, then a `messages` property on the input schema for when the flag lags behind.
    const inputSchema = revision?.data?.schemas?.inputs as Record<string, unknown> | undefined
    const isChat = useMemo(() => {
        if (revision?.flags?.is_chat) return true
        const properties = inputSchema?.properties as Record<string, unknown> | undefined
        return Boolean(properties?.messages)
    }, [inputSchema, revision?.flags?.is_chat])

    const ports = useMemo(() => extractInputPortsFromSchema(inputSchema ?? null), [inputSchema])
    const primaryKey = useMemo(() => {
        if (isChat) return "messages"
        return (
            ports.find((port) => port.type === "string")?.key ?? FALLBACK_MESSAGE_SHAPE.primaryKey
        )
    }, [isChat, ports])

    // Never locked: text typed before the agent's revision lands moves to the right key below.
    const resolving = Boolean(agentId) && !revision && latest.isPending

    // The revision can land after a message was typed, or an automation can have been saved under
    // the wrong key before this resolved at all. Either way the stored shape is migrated to
    // the one the agent takes, deleting the old key rather than leaving both. A saved automation
    // opens with the shape already known, so the second case is found by reading the stored key,
    // not by watching the shape change.
    const shape = useMemo(() => ({isChat, primaryKey}), [isChat, primaryKey])
    const previousShape = useRef(shape)
    useEffect(() => {
        const previous = previousShape.current
        previousShape.current = shape
        if (resolving) return
        const changed = previous.isChat !== shape.isChat || previous.primaryKey !== shape.primaryKey
        const [read, remap] = isEvent
            ? [parseMessageTemplate, remapMessageTemplate]
            : [getScheduleMessage, remapMessageShape]
        const from = changed
            ? previous
            : misplacedMessageShape(
                  inputsText,
                  shape,
                  ports.map((port) => port.key),
                  read,
              )
        if (!from) return
        const next = remap(inputsText, from, shape)
        if (next === inputsText) return
        try {
            onCommit(JSON.parse(next) as Record<string, unknown>)
        } catch {
            // A mapping the composer cannot read is left exactly as it was.
        }
    }, [inputsText, isEvent, onCommit, ports, resolving, shape])

    const onChange = useCallback(
        (next: string) => {
            try {
                const parsed: unknown = JSON.parse(next)
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return
                onCommit(parsed as Record<string, unknown>)
            } catch {
                // The composer only ever writes valid JSON; an unparseable value is not ours.
            }
        },
        [onCommit],
    )

    if (isEvent) {
        return (
            <EventInstruction
                inputsText={inputsText}
                addsEvent={addsEventText(inputsFields ?? {})}
                onChange={onChange}
                isChat={isChat}
                primaryKey={primaryKey}
                connectionId={connectionId}
                eventKey={eventKey}
                includeEvent={includeEvent}
                onChangeIncludeEvent={onChangeIncludeEvent}
                automation={automation}
            />
        )
    }

    return (
        <AutomationField
            label={t("automations.editor.instruction")}
            helper={t("entityUi.triggerSchedule.sentEveryRun")}
        >
            <MessageComposer
                inputsText={inputsText}
                onChange={onChange}
                isChat={isChat}
                primaryKey={primaryKey}
            />
        </AutomationField>
    )
}

function EventInstruction({
    inputsText,
    addsEvent,
    onChange,
    isChat,
    primaryKey,
    connectionId,
    eventKey,
    includeEvent,
    onChangeIncludeEvent,
    automation,
}: {
    inputsText: string
    /** Whether the dispatcher adds the event to the stored inputs; see `addsEventText`. */
    addsEvent: boolean
    onChange: (next: string) => void
    isChat: boolean
    primaryKey: string
    connectionId: string | null
    eventKey: string | null
    includeEvent: boolean
    onChangeIncludeEvent: (next: boolean) => void
    automation: Automation | null
}) {
    const t = useT(automationsEditorCatalog, triggerScheduleCatalog, triggerSharedCatalog)
    // The catalog is keyed by integration, which the automation knows only through its connection.
    const {connections} = useTriggerConnectionsQuery()
    const integrationKey =
        connections.find((connection) => connection.id === connectionId)?.integration_key ?? ""
    const {event: catalogEvent} = useTriggerEvent(integrationKey, eventKey ?? "")
    const fields = useMemo(
        () => eventFieldsFromSchema(catalogEvent?.payload ?? null),
        [catalogEvent?.payload],
    )

    const {runs} = useRecentAutomationRuns(automation)
    const lastEvent = useMemo(() => latestDeliveryEvent(runs), [runs])

    const template = parseMessageTemplate(inputsText, isChat, primaryKey)
    const used = useMemo(() => new Set(templateSelectors(template ?? "")), [template])
    const preview =
        template === null
            ? null
            : renderMessagePreview(template, lastEvent, includeEvent && addsEvent)

    const insertApi = useRef<{insert: (selector: string) => void} | null>(null)
    const onInsert = useCallback((field: EventField) => {
        insertApi.current?.insert(field.selector)
    }, [])

    return (
        <AutomationField
            label={t("automations.editor.instruction")}
            helper={t("entityUi.triggerShared.sentEachEvent")}
        >
            <div className="flex flex-col gap-4">
                <EventMessageComposer
                    inputsText={inputsText}
                    onChange={onChange}
                    isChat={isChat}
                    primaryKey={primaryKey}
                    insertApi={insertApi}
                />
                <EventFieldTags fields={fields} used={used} onInsert={onInsert} />
                <label className="flex cursor-pointer items-start gap-2 text-label font-medium leading-5 text-foreground">
                    <Checkbox
                        className="mt-0.5"
                        checked={includeEvent}
                        onCheckedChange={(checked) => onChangeIncludeEvent(checked === true)}
                    />
                    {t("automations.editor.attachEvent")}
                </label>
                {preview === null ? null : (
                    <AgentGetsRow preview={preview.trim()} hasEvent={Boolean(lastEvent)} />
                )}
            </div>
        </AutomationField>
    )
}

/** The message as the agent reads it, filled from the last event. */
const AgentGetsRow = ({preview, hasEvent}: {preview: string; hasEvent: boolean}) => {
    const t = useT(automationsEditorCatalog)
    const [open, setOpen] = useState(false)
    return (
        <ListGroup lines={2} aria-label={t("automations.editor.whatAgentGets")}>
            <ListRow
                mark={
                    <IconTile tone="muted" aria-hidden>
                        <Eye />
                    </IconTile>
                }
                title={t("automations.editor.whatAgentGets")}
                meta={
                    hasEvent
                        ? t("automations.editor.fromLastEvent")
                        : t("automations.editor.noEventReceived")
                }
                end={{
                    kind: "control",
                    node: (
                        <CaretDownIcon
                            aria-hidden
                            className={cn(
                                "size-3.5 text-muted-foreground transition-transform motion-reduce:transition-none",
                                open && "rotate-180",
                            )}
                        />
                    ),
                }}
                trigger={{"aria-expanded": open, onClick: () => setOpen((prev) => !prev)}}
                expand={{
                    open,
                    children: preview ? (
                        <p className="m-0 max-h-80 overflow-y-auto whitespace-pre-wrap break-words bg-muted p-3 text-body font-normal leading-5 text-foreground">
                            {preview}
                        </p>
                    ) : (
                        <p className="m-0 px-2 pb-3 pt-1 text-meta font-normal text-muted-foreground">
                            {t("automations.editor.nothingSent")}
                        </p>
                    ),
                }}
            />
        </ListGroup>
    )
}
