import {useEffect, useMemo, useRef, useState} from "react"

import {normalizeRepoFilters, useTriggerEvent} from "@agenta/entities/gatewayTrigger"
import {SchemaForm, type SchemaFormHandle} from "@agenta/entity-ui/gatewayTool"
import {useSchemaFormInstance} from "@agenta/entity-ui/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {FieldSkeleton, ListGroup, LoadingButton} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {ArrowLeft} from "@phosphor-icons/react"

import {LoadErrorRow} from "../LoadErrorRow"

import {eventLabel} from "./connectedApps"
import {liveConfigSchema, requiredGaps, type EventConfig} from "./eventConfig"

/**
 * The filters of one event. "Done" hands them back; it waits for the required ones, since an
 * event without them can never run.
 */
export const EventFilters = ({
    integrationKey,
    appLabel,
    eventKey,
    stored,
    onBack,
    onDone,
}: {
    /** "" for a saved event whose connection is gone. */
    integrationKey: string
    appLabel: string | null
    eventKey: string
    /** What the automation has for this event. */
    stored: EventConfig
    onBack: () => void
    onDone: (config: EventConfig | undefined) => void
}) => {
    const t = useT(automationsEditorCatalog)
    const {event, isLoading, error, refetch} = useTriggerEvent(integrationKey, eventKey)
    const schema = useMemo(() => liveConfigSchema(event?.trigger_config), [event?.trigger_config])
    // The host owns the form's state: the one way to prefill it and to read it back checked.
    const [form] = useSchemaFormInstance()
    const formRef = useRef<SchemaFormHandle>(null)
    const [values, setValues] = useState(stored)
    const [complete, setComplete] = useState(false)
    const [checking, setChecking] = useState(false)

    useEffect(() => form.setFieldsValue(stored), [form, stored])
    // A schema default fills its field with no change event, so the form's own values count too.
    useEffect(() => {
        const filled = {...(form.getFieldsValue(true) as EventConfig), ...values}
        setComplete(requiredGaps(schema, filled).length === 0)
    }, [form, schema, values])

    const loading = !event && isLoading
    const done = async () => {
        setChecking(true)
        try {
            const checked = await formRef.current?.getValues()
            onDone(checked ? normalizeRepoFilters(schema, checked) : undefined)
        } catch {
            // The form shows what is wrong on its fields.
        } finally {
            setChecking(false)
        }
    }

    return (
        <>
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
                <Button
                    type="button"
                    variant="ghost"
                    size="compact"
                    className="-ml-1 min-w-0 self-start"
                    onClick={onBack}
                >
                    <ArrowLeft aria-hidden data-icon="inline-start" />
                    <span className="truncate">
                        {appLabel
                            ? t("automations.editor.allAppEvents", {app: appLabel})
                            : t("automations.editor.allConnectedEvents")}
                    </span>
                </Button>
                <span className="min-w-0 truncate text-label font-medium text-foreground">
                    {eventLabel(event?.name, eventKey)}
                </span>
                {loading ? (
                    <>
                        <FieldSkeleton />
                        <FieldSkeleton />
                        <FieldSkeleton />
                    </>
                ) : error && !event ? (
                    <ListGroup aria-label={t("automations.editor.event")}>
                        <LoadErrorRow
                            text={t("automations.editor.loadEventsFailed")}
                            onRetry={() => void refetch()}
                        />
                    </ListGroup>
                ) : schema ? (
                    <SchemaForm
                        ref={formRef}
                        form={form}
                        schema={schema}
                        optionalLabel={(count) => t("automations.editor.optionalFilters", {count})}
                        onValuesChange={setValues}
                    />
                ) : (
                    <p className="m-0 text-label text-muted-foreground">
                        {t("automations.editor.noFilters")}
                    </p>
                )}
            </div>
            <div className="flex shrink-0 justify-end p-3 pt-0">
                <LoadingButton
                    type="button"
                    loading={checking}
                    // Without the event's detail nobody knows which filters it needs.
                    disabled={!event || !complete}
                    onClick={() => void done()}
                >
                    {t("automations.editor.done")}
                </LoadingButton>
            </div>
        </>
    )
}
