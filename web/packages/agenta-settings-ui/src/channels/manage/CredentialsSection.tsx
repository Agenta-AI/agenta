import {useT, type CatalogKey} from "@agenta/i18n"
import channelsManageCatalog from "@agenta/i18n/catalogs/channels.manage"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {FieldSkeleton, IconTile, ListGroup, ListRow, SecretField} from "@agenta/ui/composed"
import {Button, Field} from "@agenta/ui/ui"
import {KeyIcon} from "@phosphor-icons/react"

import {platformLabel} from "../helpers"
import type {ChannelPlatform} from "../types"

import {LabelledBlock} from "./parts"
import type {ChannelCredentials} from "./useChannelCredentials"

const ROW_TITLES: Record<ChannelPlatform, CatalogKey<typeof channelsManageCatalog>> = {
    slack: "channels.manage.appCredentials",
    telegram: "channels.manage.botToken",
    discord: "channels.manage.botToken",
    whatsapp: "channels.manage.accessToken",
    teams: "channels.manage.clientSecret",
}

/** The secrets of a custom install: one row, or in its place the fields that replace them. */
export const CredentialsSection = ({
    platform,
    credentials,
}: {
    platform: ChannelPlatform
    credentials: ChannelCredentials
}) => {
    const t = useT(channelsManageCatalog, commonCatalog)
    const {fields, values, saving, rejected} = credentials
    const label = {children: t("channels.manage.credentials")}
    if (!credentials.open)
        return (
            <ListGroup label={label}>
                <ListRow
                    mark={
                        <IconTile>
                            <KeyIcon />
                        </IconTile>
                    }
                    title={t(ROW_TITLES[platform])}
                    end={{
                        kind: "control",
                        node: (
                            <span className="flex items-center gap-2 text-label text-muted-foreground">
                                <span aria-hidden>••••</span>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="-mr-0.5 text-foreground in-data-[part-size=phone]:-my-1"
                                    onClick={() => void credentials.start()}
                                    data-testid="channels-update-token"
                                >
                                    {t("common.update")}
                                </Button>
                            </span>
                        ),
                    }}
                />
            </ListGroup>
        )
    return (
        <LabelledBlock label={label}>
            <div
                key={fields ? "fields" : "loading"}
                className="ag-pane-swap flex min-w-0 flex-col gap-4"
                data-testid="channels-token-form"
            >
                {fields ? (
                    fields.map((field, index) => (
                        <Field
                            key={field.name}
                            label={field.label}
                            optional={index > 0}
                            tooltip={index > 0 ? t("channels.manage.leaveEmpty") : undefined}
                            error={
                                rejected && index === 0
                                    ? t("channels.manage.credentialsRejected", {
                                          platform: platformLabel(platform),
                                      })
                                    : undefined
                            }
                        >
                            <SecretField
                                singleLine
                                autoFocus={index === 0}
                                value={values[field.name] ?? ""}
                                onChange={(value) => credentials.change(field.name, value)}
                                placeholder={
                                    platform === "slack" && field.name === "bot_token"
                                        ? "xoxb-…"
                                        : ""
                                }
                                disabled={saving}
                            />
                        </Field>
                    ))
                ) : (
                    <div role="status" aria-busy aria-label={t("common.loading")}>
                        <div className="flex flex-col gap-4">
                            {(platform === "slack" || platform === "whatsapp" ? [0, 1] : [0]).map(
                                (index) => (
                                    <FieldSkeleton key={index} />
                                ),
                            )}
                        </div>
                    </div>
                )}
            </div>
        </LabelledBlock>
    )
}
