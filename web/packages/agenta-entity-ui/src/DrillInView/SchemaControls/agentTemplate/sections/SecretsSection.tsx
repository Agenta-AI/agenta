/**
 * Secrets: the agent's secret attachments (`sandbox.credentials`). A row is the environment
 * variable; it opens the attachment. Each attach, edit and remove saves a new agent version at once.
 */
import {useMemo, useState, type ReactElement, type ReactNode} from "react"

import {
    CustomSecretFormat,
    isUserSecretBinding,
    useVaultSecret,
    type AgentSecretBinding,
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
    ListRowSkeleton,
    type BannerAction,
    type ListRowAction,
    type RowBadge,
} from "@agenta/ui/composed"
import {useScopeBadge} from "@agenta/ui/pane"
import {Trash, Vault} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import {RemoveSecretDialog} from "../../../../secret/RemoveSecretDialog"
import {DIRTY_NOTICE_DELAY_MS, useHeldTrue} from "../../../../secret/useHeldTrue"
import {needsSetupLabel, needsSetupReasonText} from "../needsSetupText"
import {usePhoneSections} from "../phoneSections"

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
    const scopeBadge = useScopeBadge()
    const {namedSecrets, loading} = useVaultSecret()
    const requirements = useAtomValue(agentRequirementsAtomFamily(revisionId))
    const dirty = useAtomValue(workflowMolecule.selectors.isDirty(revisionId))
    const discardDraft = useSetAtom(workflowMolecule.actions.discard)
    const blockedByEdits = useHeldTrue(dirty, DIRTY_NOTICE_DELAY_MS)
    const [savingDraft, setSavingDraft] = useState(false)
    // The name stays while the dialog closes.
    const [removing, setRemoving] = useState({open: false, envVar: ""})

    const namesBySlug = useMemo(
        () =>
            new Map(
                namedSecrets
                    .filter((secret) => secret.format === CustomSecretFormat.Text)
                    .map((secret) => [secret.slug, secret.name]),
            ),
        [namedSecrets],
    )

    if (!revisionId) return false

    const saved = !revisionId.startsWith("local-")
    const editable = !disabled && canEditSecrets
    const blockedReason = !saved
        ? t("entityUi.agentSecrets.saveAgentFirst")
        : blockedByEdits
          ? t("entityUi.agentSecrets.saveOrDiscardFirst")
          : undefined

    const row = (binding: AgentSecretBinding) => {
        const envVar = binding.binding.name
        const perPerson = isUserSecretBinding(binding)
        const requirement = requirements
            ? requirementForItem(requirements, {kinds: ["secret"], slug: binding.secret.slug})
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
                      onSelect: () => setRemoving({open: true, envVar}),
                  }
                : undefined
        const press = editable ? {onOpen: () => openAttach(envVar)} : {}
        return (
            <ListRow
                key={envVar}
                mark={
                    <IconTile>
                        <Vault />
                    </IconTile>
                }
                title={envVar}
                mono
                tooltip={
                    perPerson
                        ? undefined
                        : (namesBySlug.get(binding.secret.slug) ?? binding.secret.slug)
                }
                end={badge ? {kind: "badge", badge, hoverAction: remove} : undefined}
                actions={!badge && remove ? [remove] : undefined}
                disabledReason={editable ? blockedReason : undefined}
                {...press}
            />
        )
    }

    const showsLoading = loading && bindings.length > 0
    const rows = (): ReactElement[] => {
        if (showsLoading)
            return [
                <ListRowSkeleton key="first" index={0} />,
                <ListRowSkeleton key="second" index={1} />,
                <span key="status" role="status" className="sr-only">
                    {t("entityUi.agentSecrets.loadingSecrets")}
                </span>,
            ]
        if (bindings.length === 0)
            return [
                <EmptyRow key="empty" icon={<Vault />} docsHref={DOCS_HREF}>
                    {saved
                        ? t("entityUi.agentSecrets.empty")
                        : t("entityUi.agentSecrets.saveAgentFirst")}
                </EmptyRow>,
            ]
        return bindings.map(row)
    }

    const discard: BannerAction = {
        label: t("ui.viewStack.discard"),
        onSelect: () => discardDraft(revisionId),
    }
    const notice = (): ReactNode => {
        if (disabled) return undefined
        if (!canEditSecrets)
            return <Banner tone="neutral">{t("entityUi.agentSecrets.cannotEdit")}</Banner>
        // The desktop says it on the "+" and the rows.
        if (!onPhone || !blockedByEdits || !saved) return undefined
        return (
            <Banner
                tone="warning"
                actions={
                    saveDraft
                        ? [
                              discard,
                              {
                                  label: t("common.save"),
                                  busy: savingDraft,
                                  onSelect: () => {
                                      setSavingDraft(true)
                                      void saveDraft().finally(() => setSavingDraft(false))
                                  },
                              },
                          ]
                        : [discard]
                }
            >
                {t("entityUi.agentSecrets.saveOrDiscardShort")}
            </Banner>
        )
    }

    return {
        key: "secrets",
        icon: <Vault />,
        title: t("entityUi.secretViews.secrets"),
        phoneSummary:
            bindings.map((binding) => binding.binding.name).join(", ") || t("common.none"),
        add: editable
            ? {
                  kind: "action",
                  label: t("entityUi.secretAttachment.attachTitle"),
                  disabledReason: blockedReason,
                  onSelect: () => openAttach(),
              }
            : undefined,
        notice: notice(),
        // The loading rows swap with the secrets at once.
        foldKey: showsLoading ? "loading" : "secrets",
        content: [
            ...rows(),
            <RemoveSecretDialog
                key="remove-dialog"
                open={removing.open}
                onOpenChange={(open) => setRemoving((prev) => ({...prev, open}))}
                envVar={removing.envVar}
                revisionId={revisionId}
                bindings={bindings}
                onRemoved={(next) => {
                    if (next) onRevisionCommitted?.(next)
                }}
            />,
        ],
    }
}
