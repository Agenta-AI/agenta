/** What a person can do to a connection from a list: refresh, finish, revoke and delete it. */
import {useState} from "react"

import {useToolConnectionActions, type ToolConnection} from "@agenta/entities/gatewayTool"
import {useT} from "@agenta/i18n"
import integrationDrawerCatalog from "@agenta/i18n/catalogs/entityUi.integrationDrawer"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import type {RowMenuItem} from "@agenta/ui/composed"
import {TrashIcon} from "@agenta/ui/icons"
import {ArrowClockwiseIcon, MinusCircleIcon, ProhibitIcon} from "@phosphor-icons/react"

import {
    ConnectionActionDialog,
    type ConnectionAction,
} from "../../../gatewayTool/components/ConnectionActionDialog"
import {FinishConnectionDialog} from "../../../gatewayTool/components/FinishConnectionDialog"
import {useRefreshToolConnection} from "../../../gatewayTool/hooks/useRefreshToolConnection"

export interface ConnectionVerbs {
    refresh: (connection: ToolConnection) => Promise<void>
    /** Opens the dialog of a connection whose sign-in never ended. */
    finish: (connection: ToolConnection, appName: string) => void
    /** The connection's ··· menu. Without the right to change it, Revoke and Delete are not there. */
    menu: (
        connection: ToolConnection,
        label: string,
        extra?: {items?: readonly RowMenuItem[]; onRemoveFromAgent?: () => void},
    ) => {label: string; items: RowMenuItem[]}
}

type Question =
    | {kind: "finish"; connection: ToolConnection; name: string}
    | {kind: ConnectionAction; connection: ToolConnection; name: string}

export function useConnectionVerbs({
    canManage,
    onAsk,
}: {
    canManage: boolean
    /** The host asks in its own dialog and runs the action. */
    onAsk?: (action: ConnectionAction, connection: ToolConnection) => void
}) {
    const t = useT(integrationDrawerCatalog, integrationViewsCatalog)
    const refresh = useRefreshToolConnection()
    const {handleDelete, handleRevoke} = useToolConnectionActions()
    const [question, setQuestion] = useState<Question | null>(null)
    const close = () => setQuestion(null)
    const ask = canManage
        ? (kind: ConnectionAction, connection: ToolConnection, name: string) =>
              onAsk ? onAsk(kind, connection) : setQuestion({kind, connection, name})
        : undefined
    const verbs: ConnectionVerbs = {
        refresh,
        finish: (connection, name) => setQuestion({kind: "finish", connection, name}),
        menu: (connection, label, {items = [], onRemoveFromAgent} = {}) => ({
            label: t("entityUi.integrationDrawer.connectionActions"),
            items: [
                ...items,
                {
                    key: "refresh",
                    label: t("entityUi.integrationDrawer.refresh"),
                    icon: <ArrowClockwiseIcon />,
                    onSelect: () => void refresh(connection),
                },
                ...(ask
                    ? [
                          {
                              key: "revoke",
                              label: t("entityUi.integrationDrawer.revoke"),
                              icon: <ProhibitIcon />,
                              onSelect: () => ask("revoke", connection, label),
                          },
                      ]
                    : []),
                ...(onRemoveFromAgent
                    ? [
                          {
                              key: "remove",
                              label: t("entityUi.integrationViews.removeFromAgent"),
                              icon: <MinusCircleIcon />,
                              tone: "destructive" as const,
                              onSelect: onRemoveFromAgent,
                          },
                      ]
                    : []),
                ...(ask
                    ? [
                          {
                              key: "delete",
                              label: t("entityUi.integrationDrawer.delete"),
                              icon: <TrashIcon />,
                              tone: "destructive" as const,
                              onSelect: () => ask("delete", connection, label),
                          },
                      ]
                    : []),
            ],
        }),
    }
    const dialog = !question ? null : question.kind === "finish" ? (
        <FinishConnectionDialog
            name={question.name}
            apiKey={question.connection.data?.auth_scheme === "api_key"}
            onAuthorize={() => refresh(question.connection)}
            onDelete={ask && (() => ask("delete", question.connection, question.name))}
            onClose={close}
        />
    ) : (
        <ConnectionActionDialog
            action={question.kind}
            name={question.name}
            onConfirm={async () => {
                const {id} = question.connection
                if (id) await (question.kind === "delete" ? handleDelete : handleRevoke)(id)
            }}
            onClose={close}
        />
    )
    return {verbs, dialog}
}
