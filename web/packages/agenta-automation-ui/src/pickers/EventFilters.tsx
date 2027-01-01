import {useEffect, useMemo, useRef, useState} from "react"

import {normalizeRepoFilters, useTriggerEvent} from "@agenta/entities/gatewayTrigger"
import {SchemaForm, type SchemaFormHandle} from "@agenta/entity-ui/gatewayTool"
import {useSchemaFormInstance} from "@agenta/entity-ui/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {FieldSkeleton, IconTile, LoadErrorBanner, LoadingButton} from "@agenta/ui/composed"
import {ArrowLeft} from "@phosphor-icons/react"

import {eventLabel} from "./connectedApps"
import {liveConfigSchema, requiredGaps, type EventConfig} from "./eventConfig"

/** The filters of one event. "Done" waits for the required ones: without them it never runs. */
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
    const {event, isLoading, failed, retrying, refetch} = useTriggerEvent(integrationKey, eventKey)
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

    const loading = !event && isLoading && !failed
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
                <button
                    type="button"
                    onClick={onBack}
                    className="focus-ring group/back flex h-9 min-w-0 shrink-0 cursor-pointer items-center gap-2 self-start rounded-md border-0 bg-transparent p-0 font-[inherit] text-body font-normal text-foreground outline-none in-data-[part-size=phone]:h-[var(--phone-field)]"
                >
                    <IconTile aria-hidden className="transition-colors group-hover/back:bg-accent">
                        <ArrowLeft />
                    </IconTile>
                    <span className="truncate">
                        {appLabel
                            ? t("automations.editor.allAppEvents", {app: appLabel})
                            : t("automations.editor.allConnectedEvents")}
                    </span>
                </button>
                <span className="min-w-0 shrink-0 truncate text-body font-medium leading-5 text-foreground">
                    {eventLabel(event?.name, eventKey)}
                </span>
                {loading ? (
                    <>
                        <FieldSkeleton />
                        <FieldSkeleton />
                        <FieldSkeleton />
                    </>
                ) : failed && !event ? (
                    <LoadErrorBanner
                        text={t("automations.editor.loadEventsFailed")}
                        onRetry={() => void refetch()}
                        retrying={retrying}
                    />
                ) : schema ? (
                    <SchemaForm
                        ref={formRef}
                        form={form}
                        schema={schema}
                        optionalLabel={(count) => t("automations.editor.optionalFilters", {count})}
                        onValuesChange={setValues}
                    />
                ) : (
                    <p className="m-0 text-body-sm text-muted-foreground">
                        {t("automations.editor.noFilters")}
                    </p>
                )}
            </div>
            <div className="flex shrink-0 justify-end p-3 pt-0">
                <LoadingButton
                    type="button"
                    size="sm"
                    className="in-data-[part-size=phone]:h-[var(--phone-field)] in-data-[part-size=phone]:w-full"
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
