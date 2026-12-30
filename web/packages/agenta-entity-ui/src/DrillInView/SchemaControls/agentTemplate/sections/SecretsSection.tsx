/**
 * Secrets: the agent's secret attachments (`sandbox.credentials`). A row is the environment
 * variable; it opens the attachment. Each attach, edit and remove saves a new agent version at once.
 */
import {useMemo, useState, type ReactElement, type ReactNode} from "react"

import {
    CustomSecretFormat,
    isUserSecretBinding,
    useVaultSecret,
    vaultSecretsWithOrganizationQueryAtom,
    type AgentSecretBinding,
    type NamedSecretRow,
} from "@agenta/entities/secret"
import {
    agentRequirementsAtomFamily,
    requirementForItem,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import accountsCatalog from "@agenta/i18n/catalogs/entityUi.accounts"
import agentSecretsCatalog from "@agenta/i18n/catalogs/entityUi.agentSecrets"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import secretAttachmentCatalog from "@agenta/i18n/catalogs/entityUi.secretAttachment"
import secretViewsCatalog from "@agenta/i18n/catalogs/entityUi.secretViews"
import viewStackCatalog from "@agenta/i18n/catalogs/ui.viewStack"
import {
    Banner,
    EmptyRow,
    IconTile,
    ListRow,
    type BannerAction,
    type ListRowAction,
    type RowBadge,
} from "@agenta/ui/composed"
import {TrashIcon as Trash, VaultIcon as Vault} from "@agenta/ui/icons"
import {PaneConfirmDialog, useScopeBadge} from "@agenta/ui/pane"
import {useAtomValue, useSetAtom} from "jotai"

import {RemoveSecretDialog} from "../../../../secret/RemoveSecretDialog"
import {DIRTY_NOTICE_DELAY_MS, useHeldTrue} from "../../../../secret/useHeldTrue"
import {needsSetupLabel, needsSetupReasonText} from "../needsSetupText"
import {usePhoneSections} from "../phoneSections"

import {loadingRows} from "./loadingRows"
import type {SectionResult} from "./types"

const DOCS_HREF = "https://docs.agenta.ai/reference/agents/credentials-and-secrets"

export interface SecretsSectionParams {
    bindings: AgentSecretBinding[]
    revisionId: string | null
    disabled?: boolean
    canEditSecrets: boolean
    /** Opens "Attach a secret": a new attachment, or the one of `envVar`. */
    openAttach: (envVar?: string) => void
    onRevisionCommitted?: (revisionId: string) => void
    /** Saves the agent's edits now, on the auto-save's own path. Resolves false when it failed. */
    saveDraft?: () => Promise<boolean>
}

/** A project secret and an organization secret can share a slug, so the key holds both. */
const secretKey = ({slug, namespace}: {slug?: string; namespace?: string}) =>
    `${namespace ?? "project"}:${slug ?? ""}`

export const useSecretsSection = ({
    bindings,
    revisionId: shownRevisionId,
    disabled = false,
    canEditSecrets,
    openAttach,
    onRevisionCommitted,
    saveDraft,
}: SecretsSectionParams): SectionResult => {
    const t = useT(
        agentSecretsCatalog,
        secretAttachmentCatalog,
        secretViewsCatalog,
        accountsCatalog,
        commonCatalog,
        configItemsCatalog,
        viewStackCatalog,
    )
    const revisionId = shownRevisionId ?? ""
    const onPhone = usePhoneSections() !== null
    const {loading} = useVaultSecret()
    // With the organization's secrets, which an attachment can name too.
    const agentRows = useAtomValue(vaultSecretsWithOrganizationQueryAtom).data
    const dirty = useAtomValue(workflowMolecule.selectors.isDirty(revisionId))
    const blockedByEdits = useHeldTrue(dirty, DIRTY_NOTICE_DELAY_MS)

    const names = useMemo(
        () =>
            new Map(
                ((agentRows ?? []) as NamedSecretRow[])
                    .filter((secret) => secret.format === CustomSecretFormat.Text)
                    .map((secret) => [
                        secretKey({
                            slug: secret.slug,
                            namespace:
                                secret.ownerKind === "organization" ? "organization" : undefined,
                        }),
                        secret.name,
                    ]),
            ),
        [agentRows],
    )

    if (!revisionId) return false

    const saved = !revisionId.startsWith("local-")
    const editable = !disabled && canEditSecrets
    const blockedReason = !saved
        ? t("entityUi.agentSecrets.saveAgentFirst")
        : blockedByEdits
          ? t("entityUi.agentSecrets.saveOrDiscardFirst")
          : undefined

    const showsLoading = loading && bindings.length > 0
    const rows = (): ReactElement[] => {
        if (showsLoading)
            return loadingRows(
                Math.max(bindings.length, 2),
                t("entityUi.agentSecrets.loadingSecrets"),
            )
        if (bindings.length === 0)
            return [
                <EmptyRow key="empty" icon={<Vault />} docsHref={DOCS_HREF}>
                    {saved
                        ? t("entityUi.agentSecrets.empty")
                        : t("entityUi.agentSecrets.saveAgentFirst")}
                </EmptyRow>,
            ]
        return bindings.map((binding) => {
            const {slug} = binding.secret
            return (
                <SecretRow
                    key={binding.binding.name}
                    binding={binding}
                    bindings={bindings}
                    revisionId={revisionId}
                    secretName={slug ? (names.get(secretKey(binding.secret)) ?? slug) : undefined}
                    editable={editable}
                    blockedReason={blockedReason}
                    openAttach={openAttach}
                    onRevisionCommitted={onRevisionCommitted}
                />
            )
        })
    }

    const notice = (): ReactNode => {
        if (disabled) return undefined
        if (!canEditSecrets)
            return <Banner tone="neutral">{t("entityUi.agentSecrets.cannotEdit")}</Banner>
        // The desktop says it on the "+" and the rows.
        if (!onPhone || !blockedByEdits || !saved) return undefined
        return <UnsavedAgentNotice revisionId={revisionId} saveDraft={saveDraft} />
    }

    return {
        key: "secrets",
        icon: <Vault />,
        title: t("entityUi.secretViews.secrets"),
        phoneSummary:
            bindings.map((binding) => binding.binding.name).join(", ") || t("common.none"),
        add:
            editable && !showsLoading
                ? {
                      kind: "action",
                      label: t("entityUi.secretAttachment.attachTitle"),
                      disabledReason: blockedReason,
                      onSelect: () => openAttach(),
                  }
                : undefined,
        notice: notice(),
        foldKey: showsLoading ? "loading" : "secrets",
        content: rows(),
    }
}

const SecretRow = ({
    binding,
    bindings,
    revisionId,
    secretName,
    editable,
    blockedReason,
    openAttach,
    onRevisionCommitted,
}: Pick<SecretsSectionParams, "bindings" | "openAttach" | "onRevisionCommitted"> & {
    binding: AgentSecretBinding
    revisionId: string
    /** The vault secret behind it; a person's own secret has none. */
    secretName: string | undefined
    editable: boolean
    blockedReason: string | undefined
}) => {
    const t = useT(accountsCatalog, configItemsCatalog)
    const onPhone = usePhoneSections() !== null
    const scopeBadge = useScopeBadge()
    const requirements = useAtomValue(agentRequirementsAtomFamily(revisionId))
    const [removing, setRemoving] = useState(false)

    const envVar = binding.binding.name
    const perPerson = isUserSecretBinding(binding)
    const requirement = requirements
        ? requirementForItem(requirements, {
              kinds: ["secret"],
              slug: binding.secret.slug,
              namespace: binding.secret.namespace ?? null,
          })
        : undefined
    const badge: RowBadge | undefined = requirement
        ? {
              kind: "status",
              tone: "warning",
              label: needsSetupLabel(),
              tooltip: needsSetupReasonText(requirement.reason) ?? undefined,
          }
        : perPerson
          ? scopeBadge({value: "me", tooltip: t("entityUi.accounts.userSecretRow")})
          : undefined
    const remove: ListRowAction | undefined =
        editable && !blockedReason && !onPhone
            ? {
                  key: "remove",
                  label: t("entityUi.configItems.removeName", {name: envVar}),
                  icon: <Trash />,
                  onSelect: () => setRemoving(true),
              }
            : undefined
    return (
        <>
            <ListRow
                mark={
                    <IconTile>
                        <Vault />
                    </IconTile>
                }
                title={envVar}
                mono
                tooltip={perPerson ? undefined : secretName}
                end={badge && {kind: "badge", badge}}
                actions={remove && [remove]}
                disabledReason={editable ? blockedReason : undefined}
                onOpen={editable ? () => openAttach(envVar) : undefined}
            />
            <RemoveSecretDialog
                open={removing}
                onOpenChange={setRemoving}
                envVar={envVar}
                revisionId={revisionId}
                bindings={bindings}
                onRemoved={(next) => {
                    if (next) onRevisionCommitted?.(next)
                }}
            />
        </>
    )
}

/** On a phone, over the button that the agent's own unsaved changes turn off. */
const UnsavedAgentNotice = ({
    revisionId,
    saveDraft,
}: Pick<SecretsSectionParams, "saveDraft"> & {revisionId: string}) => {
    const t = useT(agentSecretsCatalog, commonCatalog, viewStackCatalog)
    const discardDraft = useSetAtom(workflowMolecule.actions.discard)
    const [saving, setSaving] = useState(false)
    const [discarding, setDiscarding] = useState(false)
    const discardLabel = t("ui.viewStack.discard")
    const discard: BannerAction = {label: discardLabel, onSelect: () => setDiscarding(true)}
    const save = async () => {
        setSaving(true)
        // A save that failed shows the pane's own save toast.
        await saveDraft?.()
        setSaving(false)
    }
    return (
        <>
            <Banner
                tone="warning"
                actions={
                    saveDraft
                        ? [
                              discard,
                              {
                                  label: t("common.save"),
                                  busy: saving,
                                  onSelect: () => void save(),
                              },
                          ]
                        : [discard]
                }
            >
                {t("entityUi.agentSecrets.saveOrDiscardShort")}
            </Banner>
            <PaneConfirmDialog
                open={discarding}
                onOpenChange={setDiscarding}
                title={t("entityUi.agentSecrets.discardTitle")}
                description={t("entityUi.agentSecrets.discardBody")}
                confirmLabel={discardLabel}
                tone="destructive"
                onConfirm={() => discardDraft(revisionId)}
            />
        </>
    )
}
