import {useRef, useState} from "react"

import {useT, type CatalogKey} from "@agenta/i18n"
import channelsManageCatalog from "@agenta/i18n/catalogs/channels.manage"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Banner, ChoiceSwitch, LoadingButton} from "@agenta/ui/composed"
import {WrenchIcon} from "@agenta/ui/icons"
import {PaneFooter, usePaneToast} from "@agenta/ui/pane"
import {Button, Field} from "@agenta/ui/ui"
import {ArrowsLeftRightIcon, PlugsIcon} from "@phosphor-icons/react"

import {answeringAgentName, connectionRowText, platformLabel} from "../helpers"
import type {ChannelConnection, ChannelPlatform} from "../types"

import {BannerText, ManageHero} from "./ManageHero"

type ManageKey = CatalogKey<typeof channelsManageCatalog>

const OWN_BOT = {title: "channels.manage.useOwnBot", note: "channels.manage.ownDescBot"} as const

const OWN: Record<ChannelPlatform, {title: ManageKey; note: ManageKey}> = {
    slack: {title: "channels.manage.useOwnApp", note: "channels.manage.ownDescSlack"},
    whatsapp: {
        title: "channels.manage.connectAnotherNumber",
        note: "channels.manage.ownDescWhatsApp",
    },
    telegram: OWN_BOT,
    discord: OWN_BOT,
    teams: OWN_BOT,
}

/** A connection that answers as another agent, or as none: take it over, or get one of its own. */
export const ConnectElsewhere = ({
    connection,
    agentName,
    hostedHandle,
    unassigned,
    onConnectHere,
    onUseOwnBot,
    onCancel,
}: {
    connection: ChannelConnection
    agentName: string
    hostedHandle: string
    /** No agent answers on it yet. */
    unassigned: boolean
    onConnectHere: () => Promise<void>
    onUseOwnBot?: () => void
    onCancel?: () => void
}) => {
    const t = useT(channelsManageCatalog, commonCatalog)
    const toast = usePaneToast()
    const [chosen, setChoice] = useState<"take" | "own">("take")
    const [busy, setBusy] = useState(false)
    const choice = onUseOwnBot ? chosen : "take"
    const platform = platformLabel(connection.platform)
    const {title} = connectionRowText(connection, hostedHandle)
    const own = OWN[connection.platform]

    const take = async () => {
        if (busy) return
        setBusy(true)
        try {
            await onConnectHere()
            toast.show({
                kind: "success",
                text: t(unassigned ? "channels.manage.connectedHere" : "channels.manage.moved", {
                    title,
                    agent: agentName,
                }),
            })
        } catch {
            toast.show({
                id: `channel-connect-here-${connection.connectionId}`,
                kind: "error",
                text: t(
                    unassigned
                        ? "channels.manage.connectHereFailed"
                        : "channels.manage.moveHereFailed",
                    {platform},
                ),
                action: {label: t("common.retry"), onSelect: () => void latest.current()},
            })
        } finally {
            setBusy(false)
        }
    }
    const latest = useRef(take)
    latest.current = take

    return (
        <div className="flex min-w-0 flex-col gap-4" data-testid="channels-connect-here">
            <ManageHero
                connection={connection}
                hostedHandle={hostedHandle}
                status={unassigned ? "off" : "live"}
                banner={
                    <Banner tone="warning">
                        {unassigned ? (
                            <BannerText title={t("channels.manage.unassignedTitle", {title})}>
                                {t("channels.manage.unassignedHelp", {agent: agentName})}
                            </BannerText>
                        ) : (
                            <BannerText
                                title={t("channels.manage.elsewhereTitle", {
                                    title,
                                    agent: answeringAgentName(connection),
                                })}
                            >
                                {t("channels.manage.elsewhereHelp")}
                            </BannerText>
                        )}
                    </Banner>
                }
            />
            {onUseOwnBot ? (
                <Field label={t("channels.manage.howConnect", {agent: agentName})}>
                    <ChoiceSwitch
                        aria-label={t("channels.manage.howConnect", {agent: agentName})}
                        stacked="auto"
                        value={choice}
                        onChange={setChoice}
                        saving={busy}
                        choices={[
                            unassigned
                                ? {
                                      value: "take",
                                      icon: <PlugsIcon />,
                                      label: t("channels.manage.connectItHere"),
                                      note: t("channels.manage.moveDescUnassigned", {
                                          agent: agentName,
                                          title,
                                      }),
                                  }
                                : {
                                      value: "take",
                                      icon: <ArrowsLeftRightIcon />,
                                      label: t("channels.manage.moveItHere"),
                                      note: t("channels.manage.moveDesc", {
                                          other: answeringAgentName(connection),
                                          title,
                                      }),
                                  },
                            {
                                value: "own",
                                icon: <WrenchIcon />,
                                label: t(own.title),
                                note: t(own.note, {agent: agentName}),
                            },
                        ]}
                    />
                </Field>
            ) : null}
            <PaneFooter>
                {onCancel ? (
                    <Button variant="ghost" disabled={busy} onClick={onCancel}>
                        {t("common.cancel")}
                    </Button>
                ) : null}
                <LoadingButton
                    loading={busy}
                    onClick={() => (choice === "own" ? onUseOwnBot?.() : void take())}
                >
                    {choice === "own"
                        ? t("common.continue")
                        : unassigned
                          ? t("common.connect")
                          : t("channels.manage.moveItHere")}
                </LoadingButton>
            </PaneFooter>
        </div>
    )
}
