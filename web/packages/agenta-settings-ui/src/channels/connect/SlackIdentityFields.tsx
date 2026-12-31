import {useEffect, useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {AutosizeTextarea, GroupLabel, InputAffix} from "@agenta/ui/composed"
import {LIFT} from "@agenta/ui/styles"
import {cn, Field, Input} from "@agenta/ui/ui"

import {
    SLACK_APP_DESCRIPTION_MAX,
    SLACK_APP_NAME_MAX,
    SLACK_BOT_HANDLE_MAX,
    defaultSlackIdentity,
    slackHandleFrom,
    unescapeUnicode,
} from "../helpers"
import type {ChannelsActions} from "../types"

export interface SlackIdentity {
    name: string
    handle: string
    description: string
    setName: (next: string) => void
    setHandle: (next: string) => void
    setDescription: (next: string) => void
    valid: boolean
    /** The manifest for this identity; null when the deployment has none. */
    manifest: string | null
    building: boolean
    build: () => Promise<void>
}

/** How a new Slack app presents itself, and the manifest that creates it so. */
export const useSlackIdentity = ({
    actions,
    agentName,
    agentDescription,
    onReady,
    onError,
}: {
    actions: ChannelsActions
    agentName?: string
    agentDescription?: string | null
    onReady: () => void
    onError: () => void
}): SlackIdentity => {
    // Null until the first edit: the fields follow the agent, which can load after this view opens.
    const [edited, setEdited] = useState<ReturnType<typeof defaultSlackIdentity> | null>(null)
    // Saved into the Slack app, so the fallback stays English.
    const identity = edited ?? defaultSlackIdentity(agentName ?? "your agent", agentDescription)
    const edit = (change: Partial<typeof identity>) => setEdited({...latest.current, ...change})
    // The handle follows the name until the user edits it by hand.
    const [handleEdited, setHandleEdited] = useState(false)
    const [manifest, setManifest] = useState<string | null>(null)
    const [building, setBuilding] = useState(false)
    // Read at the call: a Retry in a toast is older than the last edit.
    const latest = useRef(identity)
    latest.current = identity
    const alive = useRef(true)
    useEffect(() => {
        alive.current = true
        return () => {
            alive.current = false
        }
    }, [])

    const build = async () => {
        const {name, handle, description} = latest.current
        setBuilding(true)
        try {
            const info = await actions.loadSetup("slack", {
                name: name.trim(),
                handle,
                description: description.trim() || undefined,
            })
            if (!alive.current) return
            setManifest(info.manifest ? unescapeUnicode(info.manifest) : null)
            onReady()
        } catch {
            if (alive.current) onError()
        } finally {
            if (alive.current) setBuilding(false)
        }
    }

    return {
        ...identity,
        setName: (name) =>
            edit({name, handle: handleEdited ? identity.handle : slackHandleFrom(name)}),
        setHandle: (next) => {
            setHandleEdited(true)
            edit({handle: slackHandleFrom(next)})
        },
        setDescription: (description) => edit({description}),
        valid: Boolean(identity.name.trim() && identity.handle),
        manifest,
        building,
        build,
    }
}

/** The name, the handle and the description, each with its count. */
export const SlackIdentityFields = ({identity}: {identity: SlackIdentity}) => {
    const t = useT(channelsConnectCatalog, commonCatalog)
    return (
        <div className="flex flex-col gap-1.5" data-testid="channels-slack-identity">
            <GroupLabel>{t("channels.connect.identityTitle")}</GroupLabel>
            <div className="flex flex-col gap-3">
                <CountedField
                    label={t("common.name")}
                    length={identity.name.length}
                    max={SLACK_APP_NAME_MAX}
                >
                    <Input
                        value={identity.name}
                        maxLength={SLACK_APP_NAME_MAX}
                        onChange={(event) => identity.setName(event.target.value)}
                        data-testid="channels-slack-app-name"
                    />
                </CountedField>
                <CountedField
                    label={t("channels.connect.handle")}
                    length={identity.handle.length}
                    max={SLACK_BOT_HANDLE_MAX}
                    help={t("channels.connect.handleHelp")}
                >
                    <InputAffix
                        prefix={
                            <span className={cn("text-field-md text-foreground", LIFT.label)}>
                                @
                            </span>
                        }
                        className="gap-0"
                        value={identity.handle}
                        maxLength={SLACK_BOT_HANDLE_MAX}
                        onValueChange={identity.setHandle}
                        data-testid="channels-slack-app-handle"
                    />
                </CountedField>
                <CountedField
                    label={t("common.description")}
                    length={identity.description.length}
                    max={SLACK_APP_DESCRIPTION_MAX}
                    optional
                >
                    <AutosizeTextarea
                        autoSize={{minRows: 1, maxRows: 4}}
                        className="part-small:min-h-(--part-field) in-data-[part-size=narrow]:py-2.5 in-data-[part-size=phone]:px-3 in-data-[part-size=phone]:py-2"
                        value={identity.description}
                        maxLength={SLACK_APP_DESCRIPTION_MAX}
                        onChange={(event) => identity.setDescription(event.target.value)}
                        data-testid="channels-slack-app-description"
                    />
                </CountedField>
            </div>
        </div>
    )
}

const CountedField = ({
    label,
    length,
    max,
    help,
    optional,
    children,
}: {
    label: string
    length: number
    max: number
    help?: string
    optional?: boolean
    children: ReactNode
}) => (
    <Field
        label={label}
        tooltip={help}
        optional={optional}
        labelEnd={
            <span
                className={cn(
                    "text-meta font-normal tabular-nums",
                    length >= max ? "text-warning" : "text-muted-foreground",
                )}
            >
                {length}/{max}
            </span>
        }
    >
        {children}
    </Field>
)
