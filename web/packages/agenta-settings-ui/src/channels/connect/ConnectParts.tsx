import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {
    Banner,
    ChoiceSwitch,
    IconTile,
    ListGroup,
    ListRow,
    type ChoiceSwitchOption,
} from "@agenta/ui/composed"
import {PaneFooter} from "@agenta/ui/pane"
import {Button, Field} from "@agenta/ui/ui"
import {ArrowSquareOut} from "@phosphor-icons/react"

/** The space between the parts of a connect view. */
export const CONNECT_BODY = "flex min-h-full flex-1 flex-col gap-4"

/** One muted line under a choice or over the fields. */
export const ConnectNote = ({children, testId}: {children: ReactNode; testId?: string}) => (
    <p className="m-0 text-meta font-normal text-muted-foreground" data-testid={testId}>
        {children}
    </p>
)

/** A labelled choice of two: the method, or a new or existing app. */
export const ConnectChoice = <Value extends string>({
    label,
    testId,
    ...choice
}: {
    label: string
    value: Value
    choices: ChoiceSwitchOption<Value>[]
    onChange: (next: Value) => void
    disabled?: boolean
    testId: string
}) => (
    <div data-testid={testId}>
        <Field label={label}>
            <ChoiceSwitch aria-label={label} {...choice} />
        </Field>
    </div>
)

export interface ConnectStep {
    title: string
    meta: ReactNode
    /** The longer instruction, on hover. */
    tooltip?: ReactNode
    /** The page this step happens on. */
    href?: string
    /** Another action at the row's end. */
    end?: ReactNode
}

/** What to do on the platform, as numbered rows that open nothing. */
export const ConnectSteps = ({steps}: {steps: readonly ConnectStep[]}) => {
    const t = useT(channelsConnectCatalog, commonCatalog)
    return (
        <ListGroup aria-label={t("channels.connect.steps")} lines={2}>
            {steps.map(({title, meta, tooltip, href, end}, index) => {
                const node = href ? (
                    <Button variant="ghost" size="sm" asChild>
                        <a
                            href={href}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`${t("common.open")}: ${title}`}
                        >
                            <ArrowSquareOut data-icon="inline-start" />
                            {t("common.open")}
                        </a>
                    </Button>
                ) : (
                    end
                )
                return (
                    <ListRow
                        key={title}
                        mark={<IconTile>{index + 1}</IconTile>}
                        title={title}
                        meta={meta}
                        tooltip={tooltip}
                        end={node ? {kind: "control", node} : undefined}
                    />
                )
            })}
        </ListGroup>
    )
}

/** This deployment has no Agenta app or bot: the own one is the way on. */
export const HostedUnavailable = ({
    useOwnLabel,
    onUseOwn,
    onRetry,
    retrying,
}: {
    useOwnLabel: string
    onUseOwn: () => void
    onRetry: () => void
    retrying: boolean
}) => {
    const t = useT(channelsConnectCatalog, commonCatalog)
    return (
        <Banner
            tone="warning"
            actions={[{label: t("common.retry"), onSelect: onRetry, busy: retrying}]}
        >
            {t("channels.connect.hostedUnavailable")}{" "}
            <button
                type="button"
                onClick={onUseOwn}
                className="cursor-pointer rounded-sm border-0 bg-transparent p-0 font-[inherit] text-foreground underline underline-offset-2 focus-ring"
            >
                {useOwnLabel}
            </button>
        </Banner>
    )
}

/** Cancel or Back, then the one primary. */
export const ConnectFooter = ({
    onCancel,
    onBack,
    busy,
    children,
}: {
    onCancel?: () => void
    /** A step of a flow goes back one step instead. */
    onBack?: () => void
    busy?: boolean
    children: ReactNode
}) => {
    const t = useT(commonCatalog)
    const leave = onBack ?? onCancel
    return (
        <PaneFooter>
            {leave ? (
                <Button variant="ghost" disabled={busy} onClick={leave}>
                    {onBack ? t("common.back") : t("common.cancel")}
                </Button>
            ) : null}
            {children}
        </PaneFooter>
    )
}
