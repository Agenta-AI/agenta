import {useEffect, useRef} from "react"

import {useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import {
    Banner,
    FieldSkeleton,
    LoadErrorBanner,
    LoadingButton,
    SecretField,
} from "@agenta/ui/composed"
import {scrollBehavior} from "@agenta/ui/styles"
import {Field, Input, SkeletonBlock} from "@agenta/ui/ui"

import {fieldPatternError, platformLabel} from "../helpers"
import type {ChannelPlatform, ChannelSetupField} from "../types"

import type {CustomSetup} from "./useCustomSetup"

/** How many required fields a platform declares, for the loading shape. */
export const FIELD_COUNT: Record<ChannelPlatform, number> = {
    slack: 3,
    telegram: 1,
    whatsapp: 3,
    discord: 1,
    teams: 3,
}

const EMPTY_GUID = "00000000-0000-0000-0000-000000000000"

export const SetupFieldsSkeleton = ({
    platform,
    hideLabels = false,
}: {
    platform: ChannelPlatform
    hideLabels?: boolean
}) => (
    <div aria-busy className="flex flex-col gap-3">
        {Array.from({length: FIELD_COUNT[platform]}, (_, index) =>
            hideLabels ? (
                <SkeletonBlock
                    key={index}
                    shape="soft"
                    className="h-control in-data-[part-size=phone]:h-[var(--phone-field)]"
                />
            ) : (
                <FieldSkeleton key={index} />
            ),
        )}
    </div>
)

/** The declared fields, their loading shape, or why they are not here. */
export const SetupFields = ({
    platform,
    setup,
    hideLabels = false,
    help = {},
    rejection,
}: {
    platform: ChannelPlatform
    setup: CustomSetup
    /** The step over the field already names it. */
    hideLabels?: boolean
    /** Help for a field that the backend declares without one. */
    help?: Record<string, string>
    /** Why the platform refused the one field of this form. */
    rejection?: string | null
}) => {
    const t = useT(channelsConnectCatalog)
    const {fields, failed, loading, retry, values, setValue} = setup
    // Example values; the backend sends none.
    const placeholders: Partial<Record<ChannelPlatform, Record<string, string>>> = {
        slack: {bot_token: "xoxb-…"},
        telegram: {bot_token: t("channels.connect.pasteTokenTitle")},
        discord: {bot_token: t("channels.connect.pasteTokenTitle")},
        teams: {app_id: EMPTY_GUID, tenant_id: EMPTY_GUID},
    }
    if (!fields) {
        return failed ? (
            <LoadErrorBanner
                tone="warning"
                text={t("channels.connect.loadSetupError", {platform: platformLabel(platform)})}
                onRetry={retry}
                retrying={loading}
            />
        ) : (
            <SetupFieldsSkeleton platform={platform} hideLabels={hideLabels} />
        )
    }
    return (
        <div className="flex flex-col gap-3">
            {fields.map((field) => (
                <SetupField
                    key={field.name}
                    field={field}
                    help={field.help || help[field.name]}
                    value={values[field.name] ?? ""}
                    onChange={(value) => setValue(field.name, value)}
                    placeholder={placeholders[platform]?.[field.name] ?? ""}
                    hideLabel={hideLabels}
                    rejection={rejection}
                />
            ))}
        </div>
    )
}

const SetupField = ({
    field,
    help,
    value,
    onChange,
    placeholder,
    hideLabel,
    rejection,
}: {
    field: ChannelSetupField
    help?: string
    value: string
    onChange: (value: string) => void
    placeholder: string
    hideLabel: boolean
    rejection?: string | null
}) => {
    const error = fieldPatternError(field, value) ?? rejection
    const name = hideLabel ? field.label : undefined
    return (
        // On the wrapper: the masked field passes no test id on.
        <div className="ph-no-capture" data-testid={`channels-field-${field.name}`}>
            <Field
                // The word "Optional" has its own place beside the label.
                label={hideLabel ? undefined : field.label.replace(/\s*\(optional\)$/i, "")}
                optional={!hideLabel && !field.required}
                tooltip={hideLabel ? undefined : help}
                error={error ?? undefined}
            >
                {field.secret ? (
                    <SecretField
                        singleLine
                        value={value}
                        onChange={onChange}
                        placeholder={placeholder}
                        aria-label={name}
                    />
                ) : (
                    <Input
                        value={value}
                        placeholder={placeholder}
                        onChange={(event) => onChange(event.target.value)}
                        className="font-mono placeholder:font-sans"
                        aria-label={name}
                    />
                )}
            </Field>
        </div>
    )
}

/** Why the platform refused the values, over the steps and brought into view. */
export const RejectionBanner = ({
    platform,
    rejection,
}: {
    platform: ChannelPlatform
    rejection: string | null
}) => {
    const t = useT(channelsConnectCatalog)
    // The button that failed is at the foot of a form taller than the pane.
    const ref = useRef<HTMLDivElement>(null)
    useEffect(() => {
        if (rejection) ref.current?.scrollIntoView({block: "nearest", behavior: scrollBehavior()})
    }, [rejection])
    if (!rejection) return null
    return (
        <div ref={ref} data-testid="channels-connect-error">
            <Banner tone="destructive">
                <span className="block font-medium">
                    {t("channels.connect.notConnectedError", {platform: platformLabel(platform)})}
                </span>
                {rejection}
            </Banner>
        </div>
    )
}

/** The primary of a form with the declared fields. */
export const ConnectButton = ({
    setup,
    label,
    onConnect = () => void setup.connect(),
}: {
    setup: CustomSetup
    label: string
    onConnect?: () => void
}) => (
    <LoadingButton
        loading={setup.connecting}
        disabled={!setup.valid && !setup.connecting}
        onClick={onConnect}
        data-testid="channels-connect-custom"
    >
        {label}
    </LoadingButton>
)
