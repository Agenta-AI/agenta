import {useMemo, useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import publishCatalog from "@agenta/i18n/catalogs/publish"
import {createApiKey} from "@agenta/settings"
import {GroupLabel, ListGroup, ListRow, SecretField, Segmented} from "@agenta/ui/composed"
import {usePaneToast} from "@agenta/ui/pane"
import {KeyIcon} from "@phosphor-icons/react"

import {CodeBlock} from "../channels/CodeBlock"
import {CopyField} from "../channels/CopyField"

import {AGENT_INVOKE_DOCS_URL, agentInvokeUrl} from "./snippets/request"
import {buildAgentSnippets, type AgentSnippetLang} from "./snippets/snippets"

export interface AgentApiPanelProps {
    agentId: string
    projectId: string
    /** The Agenta origin, without `/api`. */
    host: string
    /** Needed to create an API key for this project. */
    workspaceId?: string | null
}

const LANGS: {value: AgentSnippetLang; label: string}[] = [
    {value: "python", label: "Python"},
    {value: "typescript", label: "TypeScript"},
    {value: "bash", label: "cURL"},
]

const KEY_TOAST = "agent-api-key"

/**
 * Channels > API: how to call the agent over HTTP. The endpoint, an API key, then one snippet
 * per language that streams by default and switches to a single JSON response. The snippets
 * follow the "Invoke an agent" docs and reference only the workflow, so they always run the
 * default variant's latest revision.
 */
export const AgentApiPanel = ({agentId, projectId, host, workspaceId}: AgentApiPanelProps) => {
    const t = useT(publishCatalog, commonCatalog)
    // The failure leaves with the view: a key that Retry makes later would have no field.
    const toast = usePaneToast(agentId)
    const [lang, setLang] = useState<AgentSnippetLang>("python")
    const [stream, setStream] = useState(true)
    const [apiKeyValue, setApiKeyValue] = useState("")
    const [creating, setCreating] = useState(false)
    const apiKey = apiKeyValue || "YOUR_API_KEY"

    const code = useMemo(() => {
        const [streaming, json] = buildAgentSnippets(lang, {host, projectId, agentId, apiKey})
        return (stream ? streaming : json).code
    }, [lang, stream, host, projectId, agentId, apiKey])

    const create = async () => {
        toast.dismiss(KEY_TOAST)
        const failed = (text: string) =>
            toast.show({
                id: KEY_TOAST,
                kind: "error",
                text,
                pinned: true,
                action: {label: t("common.retry"), onSelect: () => void create()},
            })
        if (!workspaceId) {
            failed(t("publish.noWorkspaceError"))
            return
        }
        setCreating(true)
        try {
            setApiKeyValue(await createApiKey(workspaceId, projectId))
            toast.show({kind: "success", text: t("publish.apiKeyCreated")})
        } catch {
            failed(t("publish.apiKeyCreateFailed"))
        } finally {
            setCreating(false)
        }
    }

    return (
        <div className="flex min-w-0 flex-col gap-4" data-testid="agent-api-panel">
            <CopyField
                mono
                label={t("publish.endpoint")}
                value={agentInvokeUrl({host, projectId})}
                prefix="POST"
                data-testid="agent-api-endpoint"
            />

            <div className="flex min-w-0 flex-col gap-1.5">
                <GroupLabel
                    help={t("publish.authenticateHint")}
                    action={{
                        kind: "text",
                        label: t("publish.createApiKey"),
                        icon: <KeyIcon data-icon="inline-start" />,
                        busy: creating,
                        onSelect: () => void create(),
                    }}
                >
                    {t("publish.apiKey")}
                </GroupLabel>
                <SecretField
                    singleLine
                    aria-label={t("publish.apiKey")}
                    placeholder={t("publish.apiKeyPlaceholder")}
                    value={apiKeyValue}
                    onChange={setApiKeyValue}
                />
            </div>

            <CodeBlock
                label={t("publish.code")}
                code={code}
                // Compact window: the page scrolls, not the code too (LAYOUT-01).
                maxHeightClass="max-h-105 max-sm:max-h-none"
                data-testid="agent-api-snippet"
            >
                <div className="flex min-w-0 flex-col gap-4 pb-2.5">
                    <Segmented
                        block
                        size="compact"
                        className="shadow-none in-data-[part-size=phone]:h-[var(--phone-field)]"
                        aria-label={t("publish.code")}
                        options={LANGS}
                        value={lang}
                        onChange={(next) => {
                            const picked = LANGS.find(({value}) => value === next)
                            if (picked) setLang(picked.value)
                        }}
                        data-testid="agent-api-lang"
                    />
                    <ListGroup aria-label={t("publish.streaming")}>
                        <ListRow
                            title={t("publish.streaming")}
                            end={{
                                kind: "switch",
                                label: t("publish.streaming"),
                                checked: stream,
                                onChange: setStream,
                            }}
                        />
                    </ListGroup>
                </div>
            </CodeBlock>

            <a
                href={AGENT_INVOKE_DOCS_URL}
                target="_blank"
                rel="noreferrer"
                className="w-fit rounded-sm text-meta font-normal text-foreground underline underline-offset-2 focus-ring"
            >
                {t("publish.readDocs")}
            </a>
        </div>
    )
}
