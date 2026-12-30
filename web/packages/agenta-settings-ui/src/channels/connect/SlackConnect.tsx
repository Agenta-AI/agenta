import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Banner, LoadingButton} from "@agenta/ui/composed"
import {WrenchIcon as Wrench} from "@agenta/ui/icons"
import {Button} from "@agenta/ui/ui"
import {ViewStep} from "@agenta/ui/view-stack"
import {ArrowSquareOut, CircleNotch, Cloud, FileText} from "@phosphor-icons/react"

import type {ChannelInstallMode} from "../types"
import {useChannelViewChrome} from "../viewChrome"

import {
    CONNECT_BODY,
    ConnectChoice,
    ConnectFooter,
    ConnectNote,
    HostedUnavailable,
} from "./ConnectParts"
import {ConnectButton, SetupFields} from "./SetupFields"
import {SlackIdentityFields, useSlackIdentity} from "./SlackIdentityFields"
import {SlackManifestGuide} from "./SlackManifestGuide"
import type {HostedConnectProps} from "./types"
import {useConnectToast} from "./useConnectToast"
import {useCustomSetup} from "./useCustomSetup"
import {useSlackInstall, type SlackInstallError} from "./useSlackInstall"

const STEPS = ["choose", "name", "guide", "creds"] as const
type SlackStep = (typeof STEPS)[number]

export interface SlackConnectProps extends HostedConnectProps {
    agentName?: string
    agentDescription?: string | null
    knownConnectionIds: string[]
    /** The agent already has a workspace; this one adds to it. */
    adding: boolean
}

/** Slack: the Agenta app in one click, or an app of the customer's own in a few steps. */
export const SlackConnect = ({
    actions,
    initialMode,
    hostedHandle,
    pollIntervalMs,
    agentName,
    agentDescription,
    knownConnectionIds,
    adding,
    onConnected,
    onCancel,
}: SlackConnectProps) => {
    const t = useT(channelsConnectCatalog, commonCatalog)
    const toast = useConnectToast()
    const [mode, setMode] = useState(initialMode)
    const [app, setApp] = useState<"new" | "existing">("new")
    const [step, setStep] = useState<SlackStep>("choose")

    const connected = async () => {
        await onConnected()
        toast.connected("slack")
    }
    const installErrors: Record<SlackInstallError, string> = {
        start: t("channels.connect.slackInstallStartError"),
        unfinished: t("channels.connect.slackInstallUnfinished"),
        timeout: t("channels.connect.slackInstallTimeout"),
    }
    const install = useSlackInstall({
        actions,
        knownConnectionIds,
        pollIntervalMs,
        onInstalled: connected,
        onError: (error) => toast.fail(installErrors[error], startInstall),
    })
    const startInstall = () => {
        toast.clear()
        void install.start()
    }
    const setup = useCustomSetup({
        platform: "slack",
        actions,
        enabled: mode === "custom",
        onCreated: connected,
        onRejected: (message) => toast.fail(message, connect),
    })
    const connect = () => {
        toast.clear()
        void setup.connect()
    }
    const identity = useSlackIdentity({
        actions,
        agentName,
        agentDescription,
        onReady: () => setStep("guide"),
        onError: () => toast.fail(t("channels.connect.manifestFailed"), prepare),
    })
    const prepare = () => {
        toast.clear()
        void identity.build()
    }

    const changeMode = (next: ChannelInstallMode) => {
        toast.clear()
        install.stop()
        setMode(next)
    }
    const goTo = (next: SlackStep) => {
        toast.clear()
        setup.clearRejection()
        setStep(next)
    }
    const previous: SlackStep =
        step === "guide" ? "name" : step === "creds" && app === "new" ? "guide" : "choose"
    const back = () => goTo(previous)

    const titles: Record<Exclude<SlackStep, "choose">, string> = {
        name: t("common.name"),
        guide: t("channels.connect.stepCreateApp"),
        creds: t("common.connect"),
    }
    useChannelViewChrome({
        step:
            step === "choose"
                ? undefined
                : {title: titles[step], onBack: back, onExit: () => goTo("choose")},
    })

    const screens: Record<SlackStep, () => ReactNode> = {
        choose: () => (
            <>
                <ConnectChoice
                    label={t("channels.connect.connectWith")}
                    testId="channels-method"
                    value={mode}
                    onChange={changeMode}
                    choices={[
                        {
                            value: "hosted",
                            label: t("channels.connect.agentaApp"),
                            note: t("channels.connect.agentaAppDesc", {handle: hostedHandle}),
                            icon: <Cloud />,
                        },
                        {
                            value: "custom",
                            label: t("channels.connect.ownApp"),
                            note: t("channels.connect.ownAppDesc"),
                            icon: <Wrench />,
                        },
                    ]}
                />
                <div key={mode} className="ag-pane-swap flex flex-col gap-4">
                    {mode === "custom" ? (
                        <ConnectChoice
                            label={t("channels.connect.yourApp")}
                            testId="channels-slack-app"
                            value={app}
                            onChange={setApp}
                            choices={[
                                {
                                    value: "new",
                                    label: t("channels.connect.newApp"),
                                    note: t("channels.connect.newAppDesc", {
                                        agent: agentName ?? t("channels.connect.yourAgent"),
                                    }),
                                    icon: <FileText />,
                                },
                                {
                                    value: "existing",
                                    label: t("channels.connect.existingApp"),
                                    note: t("channels.connect.existingAppDesc"),
                                    icon: <ArrowSquareOut />,
                                },
                            ]}
                        />
                    ) : install.unavailable ? (
                        <HostedUnavailable
                            useOwnLabel={t("channels.connect.useOwnApp")}
                            onUseOwn={() => changeMode("custom")}
                            onRetry={startInstall}
                            retrying={install.busy}
                        />
                    ) : install.url ? (
                        <Banner tone="info" icon={<CircleNotch className="animate-spin" />}>
                            {t("channels.connect.finishInSlack")}{" "}
                            <a
                                href={install.url}
                                target="_blank"
                                rel="noreferrer"
                                className="rounded-sm text-foreground underline underline-offset-2 focus-ring"
                            >
                                {t("channels.connect.openAgain")}
                            </a>
                        </Banner>
                    ) : (
                        <ConnectNote testId="channels-connect-note">
                            {adding
                                ? t("channels.connect.slackNoteAdding")
                                : t("channels.connect.slackNote")}
                        </ConnectNote>
                    )}
                </div>
                <ConnectFooter onCancel={install.busy ? install.stop : onCancel}>
                    {mode === "hosted" ? (
                        <LoadingButton
                            loading={install.busy && !install.unavailable}
                            disabled={install.unavailable}
                            onClick={startInstall}
                            data-testid="channels-add-to-slack"
                        >
                            <ArrowSquareOut data-icon="inline-start" />
                            {t("channels.connect.addToSlack")}
                        </LoadingButton>
                    ) : (
                        <Button
                            onClick={() => goTo(app === "new" ? "name" : "creds")}
                            data-testid="channels-slack-custom-continue"
                        >
                            {t("common.continue")}
                        </Button>
                    )}
                </ConnectFooter>
            </>
        ),
        name: () => (
            <>
                <SlackIdentityFields identity={identity} />
                <ConnectFooter onBack={back} busy={identity.building}>
                    <LoadingButton
                        loading={identity.building}
                        disabled={!identity.valid && !identity.building}
                        onClick={prepare}
                        data-testid="channels-slack-identity-next"
                    >
                        {t("common.next")}
                    </LoadingButton>
                </ConnectFooter>
            </>
        ),
        guide: () => (
            <>
                <SlackManifestGuide manifest={identity.manifest} />
                <ConnectFooter onBack={back}>
                    <Button onClick={() => goTo("creds")}>{t("common.next")}</Button>
                </ConnectFooter>
            </>
        ),
        creds: () => (
            <>
                <ConnectNote>{t("channels.connect.credsBody")}</ConnectNote>
                <SetupFields platform="slack" setup={setup} />
                <ConnectFooter onBack={back} busy={setup.connecting}>
                    <ConnectButton
                        setup={setup}
                        label={t("channels.connect.connectApp")}
                        onConnect={connect}
                    />
                </ConnectFooter>
            </>
        ),
    }
    return (
        <ViewStep step={step} index={STEPS.indexOf(step)} className={CONNECT_BODY}>
            {screens[step]()}
        </ViewStep>
    )
}
