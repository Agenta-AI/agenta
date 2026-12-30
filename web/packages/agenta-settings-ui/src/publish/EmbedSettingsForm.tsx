import {useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import publishCatalog from "@agenta/i18n/catalogs/publish"
import viewStackCatalog from "@agenta/i18n/catalogs/ui.viewStack"
import {SINGLE_ATTEMPT} from "@agenta/shared/utils"
import {LoadingButton} from "@agenta/ui/composed"
import {PaneConfirmDialog, PaneFooter, UnsavedChangesDialog, usePaneToast} from "@agenta/ui/pane"
import {Button, Field, Input} from "@agenta/ui/ui"
import {ArchiveIcon} from "@phosphor-icons/react"
import {useMutation, useQueryClient, type QueryKey} from "@tanstack/react-query"

import {useChannelViewChrome} from "../channels/viewChrome"

import {
    appearanceSummary,
    archiveEmbed,
    domainsSummary,
    embedErrors,
    MAX_STARTERS,
    NO_ERRORS,
    saveEmbed,
    type Embed,
    type EmbedClient,
    type EmbedErrors,
    type EmbedSettings,
} from "./embedApi"
import {EmbedAppearanceFields} from "./EmbedAppearanceFields"
import {EmbedDomainsField} from "./EmbedDomainsField"
import {EmbedSection} from "./EmbedSection"
import {EmbedSnippet} from "./EmbedSnippet"

const SAVE_TOAST = "agent-embed-save"

const formOf = (embed: Embed): EmbedSettings => ({
    ...embed,
    appearance: {
        ...embed.appearance,
        starters: Array.from(
            {length: MAX_STARTERS},
            (_, index) => embed.appearance.starters[index] ?? "",
        ),
    },
})

/** Leaving with edits: where to go after the answer, and why its Save did not work. */
interface Leaving {
    leave: () => void
    failure?: string
}

/** One embed: its name, the snippet, its domains and appearance, a live preview, and archive. */
export const EmbedSettingsForm = ({
    client,
    projectId,
    embed,
    queryKey,
    widgetUrl,
    onBack,
}: {
    client: EmbedClient
    projectId: string
    embed: Embed
    /** The list this embed comes from, read again after a change. */
    queryKey: QueryKey
    widgetUrl: (embedId: string) => string
    onBack: () => void
}) => {
    const t = useT(commonCatalog, publishCatalog, viewStackCatalog)
    const queryClient = useQueryClient()
    const toast = usePaneToast(embed.id)
    const scope = {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT}

    const [draft, setDraft] = useState(() => formOf(embed))
    const [saved, setSaved] = useState(draft)
    const [errors, setErrors] = useState<EmbedErrors>(NO_ERRORS)
    // Bumped on each save, so the preview reloads with the new settings.
    const [previewKey, setPreviewKey] = useState(0)
    const [archiving, setArchiving] = useState(false)
    const [leaving, setLeaving] = useState<Leaving | null>(null)
    const dirty = JSON.stringify(draft) !== JSON.stringify(saved)

    const save = useMutation({
        mutationFn: (settings: EmbedSettings) => saveEmbed(client, scope, settings),
        onSuccess: (_, settings) => {
            setSaved(settings)
            setPreviewKey((key) => key + 1)
            return queryClient.invalidateQueries({queryKey})
        },
    })

    const set = (patch: Partial<EmbedSettings>) => setDraft((d) => ({...d, ...patch}))
    // An edit makes the last refusal of its field stale.
    const settle = (...fields: (keyof EmbedErrors)[]) =>
        setErrors((last) => fields.reduce((next, field) => ({...next, [field]: null}), last))

    const submit = async () => {
        const leave = leaving?.leave
        toast.dismiss(SAVE_TOAST)
        const refused = embedErrors(draft)
        setErrors(refused)
        if (Object.values(refused).some(Boolean)) {
            setLeaving(null)
            return
        }
        try {
            await save.mutateAsync(draft)
        } catch (error) {
            const text = error instanceof Error ? error.message : t("publish.saveEmbedError")
            if (leave) setLeaving({leave, failure: text})
            toast.show({
                id: SAVE_TOAST,
                kind: "error",
                text,
                pinned: true,
                action: {label: t("common.retry"), onSelect: () => void latest.current()},
            })
            return
        }
        leave?.()
    }
    // Retry sends what the form holds when it is pressed, and leaves only if the question is open.
    const latest = useRef(submit)
    latest.current = submit

    const ask = (leave: () => void) => setLeaving({leave})
    const title = saved.name.trim() || t("publish.embed")
    useChannelViewChrome({
        title,
        menu: [
            {
                key: "archive",
                label: t("common.archive"),
                icon: <ArchiveIcon />,
                tone: "destructive",
                onSelect: () => setArchiving(true),
            },
        ],
        guard: dirty ? ask : undefined,
    })

    return (
        <div className="flex min-w-0 flex-col gap-4" data-testid="agent-embed-settings">
            <Field label={t("common.name")}>
                <Input
                    value={draft.name}
                    onChange={(e) => set({name: e.target.value})}
                    data-testid="agent-embed-name"
                />
            </Field>

            <EmbedSection
                title={t("publish.addToWebsite")}
                defaultOpen
                testId="agent-embed-snippet-section"
            >
                <EmbedSnippet
                    client={client}
                    projectId={projectId}
                    connectionId={embed.id}
                    restricted={draft.restricted}
                />
            </EmbedSection>

            <EmbedSection
                title={t("publish.specificDomains")}
                summary={domainsSummary(draft)}
                errors={errors.domains ? 1 : 0}
                testId="agent-embed-domains-section"
            >
                <EmbedDomainsField
                    value={draft}
                    error={errors.domains}
                    onChange={(patch) => {
                        set(patch)
                        settle("domains")
                    }}
                />
            </EmbedSection>

            <EmbedSection
                title={t("publish.appearance")}
                summary={appearanceSummary(draft.appearance)}
                errors={[errors.avatar, errors.accent].filter(Boolean).length}
                testId="agent-embed-appearance-section"
            >
                <EmbedAppearanceFields
                    name={draft.name}
                    value={draft.appearance}
                    errors={errors}
                    onChange={(patch) => {
                        setDraft((d) => ({...d, appearance: {...d.appearance, ...patch}}))
                        if (patch.accent !== undefined) settle("accent")
                        if (patch.avatarUrl !== undefined) settle("avatar")
                    }}
                />
            </EmbedSection>

            <EmbedSection
                title={t("publish.preview")}
                summary="400 × 600"
                testId="agent-embed-preview-section"
            >
                <p className="m-0 text-meta font-normal text-muted-foreground">
                    {t("publish.previewHint")}
                </p>
                <iframe
                    key={previewKey}
                    title={t("publish.preview")}
                    src={widgetUrl(embed.embedId)}
                    className="box-border h-75 w-full rounded-md border border-solid border-border bg-background"
                    data-testid="agent-embed-preview"
                />
            </EmbedSection>

            <PaneFooter>
                <Button
                    variant="ghost"
                    disabled={save.isPending}
                    onClick={() => (dirty ? ask(onBack) : onBack())}
                >
                    {t("common.cancel")}
                </Button>
                <LoadingButton
                    disabled={!dirty}
                    loading={save.isPending}
                    onClick={() => void submit()}
                    data-testid="agent-embed-save"
                >
                    {t("common.save")}
                </LoadingButton>
            </PaneFooter>

            <PaneConfirmDialog
                open={archiving}
                onOpenChange={setArchiving}
                tone="destructive"
                title={t("publish.archiveTitle")}
                description={t("publish.archiveDescription")}
                confirmLabel={t("common.archive")}
                errorText={t("publish.archiveEmbedError")}
                onConfirm={async () => {
                    await archiveEmbed(client, scope, embed.id)
                    onBack()
                    toast.show({kind: "success", text: t("publish.embedArchived")})
                    await queryClient.invalidateQueries({queryKey})
                }}
            />
            <UnsavedChangesDialog
                question={
                    leaving
                        ? {
                              description: t("ui.viewStack.leaveLoses", {name: title}),
                              offer: "save",
                              problem: leaving.failure
                                  ? {kind: "save-failed", text: leaving.failure}
                                  : undefined,
                          }
                        : null
                }
                saving={save.isPending}
                onAnswer={(answer) => {
                    if (answer === "save") {
                        void submit()
                        return
                    }
                    setLeaving(null)
                    if (answer === "discard") leaving?.leave()
                }}
            />
        </div>
    )
}
