/**
 * Gateway-trigger entity UI.
 *
 * The trigger parts the automation views are made of: schedule, message and event fields, the
 * connect dialog and the delivery details. State and data come from
 * `@agenta/entities/gatewayTrigger`.
 */

export {TriggerConnectDialog} from "./drawers/TriggerConnectDialog"
export {default as TriggerDeliveriesDrawer} from "./drawers/TriggerDeliveriesDrawer"

export {
    ChipRow,
    PickerChip,
    ScheduleBuilderField,
    ScheduleBuilderPanel,
    useScheduleBuilder,
    type ScheduleBuilderControls,
} from "./drawers/ScheduleBuilderField"
export {englishScheduleText, nextRunDate, scheduleTextNow} from "./scheduleText"
export {MessageComposer} from "./drawers/schedule/MessageComposer"
export {EventMessageComposer} from "./drawers/subscription/EventMessageComposer"
export {EventFieldTags} from "./drawers/subscription/EventFieldTags"
// The reference-family rules a rebind has to obey (`application_*` vs `workflow_*`, variant for
// "latest" vs revision for pinned). A host that rebinds a trigger needs them
// or it writes a binding the backend can't resolve.
export {
    buildTriggerReferences,
    EMPTY_BINDING,
    parseStoredBinding,
    type TriggerBinding,
} from "./drawers/shared/triggerBinding"
// SchemaForm keeps its state in a form instance the HOST owns (see the DELIBERATE RESIDUE note in
// SchemaForm.tsx). Re-exported so a host can prefill and read back `trigger_config` filters
// without taking a direct dependency on the engine.
export {useForm as useSchemaFormInstance} from "@rc-component/form"
