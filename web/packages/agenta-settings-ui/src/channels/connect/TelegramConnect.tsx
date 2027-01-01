import {useState} from "react"

import {richText, useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Banner, EmptyBlock, LoadingButton, PART} from "@agenta/ui/composed"
import {ArrowClockwiseIcon as ArrowClockwise, WrenchIcon as Wrench} from "@agenta/ui/icons"
import {usePaneAnnounce} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/styles"
import {Button} from "@agenta/ui/ui"
import {
    ArrowSquareOut,
    CheckCircle,
    CircleNotch,
    Clock,
    Cloud,
    QrCode as QrCodeIcon,
} from "@phosphor-icons/react"

import type {ChannelInstallMode} from "../types"

import {
    CONNECT_BODY,
    ConnectChoice,
    ConnectFooter,
    ConnectNote,
    ConnectSteps,
    HostedUnavailable,
} from "./ConnectParts"
import {ConnectButton, SetupFields} from "./SetupFields"
import {TelegramQr, TelegramQrSkeleton} from "./TelegramQr"
import type {HostedConnectProps} from "./types"
import {useConnectToast} from "./useConnectToast"
import {useCustomSetup} from "./useCustomSetup"
import {useTelegramLink, type TelegramLinkState} from "./useTelegramLink"

const BOT_FATHER_URL = "https://t.me/BotFather"
/** Where a self-hosted deployment learns to run the Agenta bot itself. */
const HOSTED_BOT_DOCS_URL = "https://docs.agenta.ai/self-host/channels/telegram-hosted-bot"

export interface TelegramConnectProps extends HostedConnectProps {
    /** The agent already answers through the Agenta bot, so that method is off. */
    hostedConnectedHere: boolean
}

/** The bot a link opens (t.me/<bot>?start=…), else the default one. */
const botOf = (url: string | undefined, fallback: string): string => {
    if (!url || !URL.canParse(url)) return fallback
    const bot = new URL(url).pathname.replace(/^\/+/, "")
    return bot ? `@${bot}` : fallback
}

const command = {cmd: (text: string) => <code className="font-mono text-code">{text}</code>}

/** Telegram: a one-time link to the Agenta bot, or a bot of the customer's own. */
export const TelegramConnect = ({
    actions,
    initialMode,
    hostedHandle,
    hostedConnectedHere,
    pollIntervalMs,
    onConnected,
    onCancel,
}: TelegramConnectProps) => {
    const t = useT(channelsConnectCatalog, commonCatalog)
    const toast = useConnectToast()
    const announce = usePaneAnnounce()
    const [mode, setMode] = useState<ChannelInstallMode>(
        hostedConnectedHere ? "custom" : initialMode,
    )
    const link = useTelegramLink({
        actions,
        enabled: mode === "hosted",
        pollIntervalMs,
        onLinked: async () => {
            await onConnected()
            toast.success(t("channels.connect.telegramLinked"))
        },
        onUnconfirmed: onConnected,
    })
    const getLink = () => {
        announce(t("channels.connect.gettingLink"))
        void link.mint()
    }
    const setup = useCustomSetup({
        platform: "telegram",
        actions,
        enabled: mode === "custom",
        onCreated: async () => {
            await onConnected()
            toast.connected("telegram")
        },
    })
    const changeMode = (next: ChannelInstallMode) => {
        setup.clearRejection()
        setMode(next)
    }

    return (
        <div className={CONNECT_BODY}>
            <ConnectChoice
                label={t("channels.connect.connectWith")}
                testId="channels-method"
                value={mode}
                onChange={changeMode}
                disabled={setup.connecting}
                choices={[
                    {
                        value: "hosted",
                        label: t("channels.connect.agentaBot"),
                        note: hostedConnectedHere
                            ? t("channels.connect.agentaBotConnected", {handle: hostedHandle})
                            : t("channels.connect.agentaBotDesc"),
                        icon: <Cloud />,
                        disabled: hostedConnectedHere,
                    },
                    {
                        value: "custom",
                        label: t("channels.connect.ownBot"),
                        note: t("channels.connect.ownBotDesc"),
                        icon: <Wrench />,
                    },
                ]}
            />
            <div key={mode} className="ag-pane-swap flex flex-col gap-4">
                {mode === "hosted" ? (
                    <HostedLink
                        link={link}
                        handle={botOf(link.link?.url, hostedHandle)}
                        onRetry={getLink}
                        onUseOwn={() => changeMode("custom")}
                    />
                ) : (
                    <>
                        {hostedConnectedHere ? (
                            <ConnectNote testId="channels-connect-note">
                                {t("channels.connect.telegramCustomNote")}
                            </ConnectNote>
                        ) : null}
                        <ConnectSteps
                            steps={[
                                {
                                    title: t("channels.connect.botFatherTitle"),
                                    meta: richText(t("channels.connect.botFatherBody"), command),
                                    tooltip: richText(t("channels.connect.botFatherHelp"), command),
                                    href: BOT_FATHER_URL,
                                },
                                {
                                    title: t("channels.connect.pasteTokenTitle"),
                                    meta: t("channels.connect.pasteTokenBody"),
                                },
                            ]}
                        />
                        <SetupFields
                            platform="telegram"
                            setup={setup}
                            hideLabels
                            rejection={setup.rejection}
                        />
                    </>
                )}
            </div>
            <ConnectFooter onCancel={onCancel} busy={setup.connecting}>
                {mode === "custom" ? (
                    <ConnectButton setup={setup} label={t("channels.connect.connectBot")} />
                ) : (
                    <LinkButton link={link} onGetLink={getLink} onDone={onConnected} />
                )}
            </ConnectFooter>
        </div>
    )
}

/** Each state of the link swaps in place under the choice. */
const HostedLink = ({
    link,
    handle,
    onRetry,
    onUseOwn,
}: {
    link: TelegramLinkState
    handle: string
    onRetry: () => void
    onUseOwn: () => void
}) => {
    const t = useT(channelsConnectCatalog)
    const showsCode = link.step === "qr" || link.step === "waiting"
    return (
        <div
            key={showsCode ? "code" : link.step}
            className="ag-pane-swap flex flex-col gap-4"
            data-testid="channels-telegram-link"
        >
            {link.step === "idle" ? (
                <>
                    <div className={cn("rounded-md", PART.ring)}>
                        <EmptyBlock
                            icon={<QrCodeIcon aria-hidden />}
                            title={t("channels.connect.getLinkTitle")}
                            description={t("channels.connect.getLinkBody", {handle})}
                        />
                    </div>
                    <ConnectNote testId="channels-connect-note">
                        {t("channels.connect.telegramHostedNote")}
                    </ConnectNote>
                </>
            ) : null}
            {link.step === "preparing" ? <TelegramQrSkeleton /> : null}
            {showsCode && link.link ? (
                <TelegramQr url={link.link.url} handle={handle} expiresAt={link.expiresAt} />
            ) : null}
            {link.step === "waiting" ? (
                <div className="ag-pane-swap" data-testid="channels-telegram-waiting">
                    <Banner
                        tone="info"
                        icon={<CircleNotch className="animate-spin" />}
                        actions={[
                            {
                                label: t("channels.connect.alreadyLinked"),
                                onSelect: () => void link.check(),
                                busy: link.checking,
                            },
                        ]}
                    >
                        {t("channels.connect.waitingTelegram")}
                    </Banner>
                </div>
            ) : null}
            {link.step === "linked" ? (
                <Banner tone="info" icon={<CheckCircle />}>
                    {t("channels.connect.telegramLinked")}
                </Banner>
            ) : null}
            {link.step === "expired" ? (
                <Banner tone="warning" icon={<Clock />}>
                    {t("channels.connect.linkExpired")}
                </Banner>
            ) : null}
            {link.step === "unavailable" ? (
                <>
                    <HostedUnavailable
                        useOwnLabel={t("channels.connect.useOwnBot")}
                        onUseOwn={onUseOwn}
                        onRetry={onRetry}
                        retrying={link.minting}
                    />
                    <ConnectNote>
                        <a
                            href={HOSTED_BOT_DOCS_URL}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded-sm text-muted-foreground underline underline-offset-2 hover:text-foreground focus-ring"
                        >
                            {t("channels.connect.hostedDocsLink")}
                        </a>
                    </ConnectNote>
                </>
            ) : null}
        </div>
    )
}

const LinkButton = ({
    link,
    onGetLink,
    onDone,
}: {
    link: TelegramLinkState
    onGetLink: () => void
    onDone: () => Promise<void> | void
}) => {
    const t = useT(channelsConnectCatalog, commonCatalog)
    if ((link.step === "qr" || link.step === "waiting") && link.link)
        return (
            <Button asChild>
                <a
                    href={link.link.url}
                    target="_blank"
                    rel="noreferrer"
                    onClick={link.wait}
                    data-testid="channels-continue-in-telegram"
                >
                    <ArrowSquareOut data-icon="inline-start" />
                    {t("channels.connect.openInTelegram")}
                </a>
            </Button>
        )
    // Linked, but the reload did not show the connection yet.
    if (link.step === "linked")
        return <Button onClick={() => void onDone()}>{t("common.done")}</Button>
    if (link.step === "expired")
        return (
            <Button onClick={onGetLink}>
                <ArrowClockwise data-icon="inline-start" />
                {t("channels.connect.getNewLink")}
            </Button>
        )
    return (
        <LoadingButton
            loading={link.step === "preparing"}
            disabled={link.step === "unavailable"}
            onClick={onGetLink}
            data-testid="channels-get-telegram-link"
        >
            {t("channels.connect.getLink")}
        </LoadingButton>
    )
}
