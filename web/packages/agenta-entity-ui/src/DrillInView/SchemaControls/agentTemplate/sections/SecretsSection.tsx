/**
 * Secrets (F04 f3): the agent's secret attachments (`sandbox.credentials`), a section of its own
 * after Skills. A row shows the environment variable over the secret it reads; a click opens
 * "Attach a secret" to edit it; the bin asks first (F06 f3). Each attach, edit and remove saves a
 * new agent version at once, as production does.
 */
import {useMemo, useState} from "react"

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
    commitAgentCredentialsAtom,
    requirementForItem,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {createT, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import agentSecretsCatalog from "@agenta/i18n/catalogs/entityUi.agentSecrets"
import modelHarnessCatalog from "@agenta/i18n/catalogs/entityUi.modelHarness"
import secretAttachmentCatalog from "@agenta/i18n/catalogs/entityUi.secretAttachment"
import secretViewsCatalog from "@agenta/i18n/catalogs/entityUi.secretViews"
import {Plus, Vault} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import {ACCOUNT_COPY} from "../../../../accounts/copy"
import {ItemRow, ItemRowSkeleton} from "../ItemRow"
import {needsSetupStatus} from "../needsSetup"
import {SectionAddButton} from "../SectionAddButton"
import {SectionEmpty} from "../SectionEmpty"
import {RemoveFromAgentDialog} from "../views/RemoveFromAgentDialog"

import type {SectionIndicatorFor, SectionResult} from "./types"

const tNow = createT(
    commonCatalog,
    secretViewsCatalog,
    modelHarnessCatalog,
    secretAttachmentCatalog,
)

export interface SecretsSectionParams {
    sectionIndicator: SectionIndicatorFor
    bindings: AgentSecretBinding[]
    revisionId: string | null
    disabled?: boolean
    canEditSecrets: boolean
    /** Opens "Attach a secret": a new attachment, or the one of `envVar`. */
    openAttach: (envVar?: string) => void
    onRevisionCommitted?: (revisionId: string) => void
}

export const secretsSection = ({
    sectionIndicator,
    bindings,
    revisionId,
    disabled,
    canEditSecrets,
    openAttach,
    onRevisionCommitted,
}: SecretsSectionParams): SectionResult =>
    Boolean(revisionId) && {
        key: "secrets",
        icon: <Vault size={14} />,
        title: tNow("entityUi.secretViews.secrets"),
        summary: bindings.length
            ? tNow("entityUi.modelHarness.attachedCount", {count: bindings.length})
            : tNow("common.none"),
        empty: bindings.length === 0,
        // The phone row lists the variables (M07: "BILLING_API_KEY, GITHUB_TOKEN").
        phoneSummary:
            bindings.map((binding) => binding.binding.name).join(", ") || tNow("common.none"),
        indicator: sectionIndicator("secrets"),
        extra: !disabled ? (
            <SecretsAddButton
                revisionId={revisionId ?? ""}
                canEditSecrets={canEditSecrets}
                onAdd={() => openAttach()}
            />
        ) : undefined,
        docsHref: "https://docs.agenta.ai/reference/agents/credentials-and-secrets",
        emptyAction: !disabled
            ? {
                  label: tNow("entityUi.secretAttachment.attachTitle"),
                  onClick: () => openAttach(),
              }
            : undefined,
        phoneAction: !disabled
            ? {
                  label: tNow("entityUi.secretAttachment.attachTitle"),
                  icon: <Plus className="size-3.5" />,
                  onClick: () => openAttach(),
              }
            : undefined,
        // Closed by default (canvas S02 opens Instructions and Integrations only).
        defaultOpen: false,
        content: (
            <SecretsSectionBody
                revisionId={revisionId ?? ""}
                bindings={bindings}
                disabled={disabled}
                canEditSecrets={canEditSecrets}
                openAttach={openAttach}
                onRevisionCommitted={onRevisionCommitted}
            />
        ),
    }

/** A project secret and an organization secret can share a slug, so the key holds both. */
const secretKey = ({slug, namespace}: {slug?: string; namespace?: string}) =>
    `${namespace ?? "project"}:${slug ?? ""}`

/** A saved revision with no change waiting: the production rule for attach and remove. */
const useCanChange = (revisionId: string, canEditSecrets: boolean, disabled?: boolean) => {
    const dirty = useAtomValue(workflowMolecule.selectors.isDirty(revisionId))
    const committed = Boolean(revisionId) && !revisionId.startsWith("local-")
    return {dirty, committed, canChange: committed && !disabled && canEditSecrets && !dirty}
}

const SecretsAddButton = ({
    revisionId,
    canEditSecrets,
    onAdd,
}: {
    revisionId: string
    canEditSecrets: boolean
    onAdd: () => void
}) => {
    const t = useT(secretAttachmentCatalog)
    const {canChange} = useCanChange(revisionId, canEditSecrets)
    return (
        <SectionAddButton
            label={t("entityUi.secretAttachment.attachTitle")}
            disabled={!canChange}
            onClick={(event) => {
                // The button sits in the section header, which toggles on click.
                event.stopPropagation()
                onAdd()
            }}
        />
    )
}

export const SecretsSectionBody = ({
    revisionId,
    bindings,
    disabled,
    canEditSecrets,
    openAttach,
    onRevisionCommitted,
}: {
    revisionId: string
    bindings: AgentSecretBinding[]
    disabled?: boolean
    canEditSecrets: boolean
    openAttach: (envVar?: string) => void
    onRevisionCommitted?: (revisionId: string) => void
}) => {
    const t = useT(agentSecretsCatalog)
    const {loading} = useVaultSecret()
    // With the organization's secrets, which an attachment can name too.
    const agentRows = useAtomValue(vaultSecretsWithOrganizationQueryAtom).data
    const requirements = useAtomValue(agentRequirementsAtomFamily(revisionId))
    const commit = useSetAtom(commitAgentCredentialsAtom)
    const {dirty, committed, canChange} = useCanChange(revisionId, canEditSecrets, disabled)
    // The row the dialog is for, by its variable: a commit elsewhere can reorder the list.
    const [removing, setRemoving] = useState<string | null>(null)
    const [removePending, setRemovePending] = useState(false)
    const [removeError, setRemoveError] = useState<string | null>(null)

    const namesBySlug = useMemo(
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

    // The agent can change while the dialog is open (a builder edit); the dialog then says why.
    const saveWithoutRemoved = async () => {
        if (removing === null) return
        // Already gone (removed elsewhere while the dialog was open): nothing to save.
        if (!bindings.some((binding) => binding.binding.name === removing)) {
            setRemoving(null)
            return
        }
        if (!committed) throw new Error(t("entityUi.agentSecrets.saveAgentFirst"))
        if (dirty) throw new Error(t("entityUi.agentSecrets.saveOrDiscardFirst"))
        const result = await commit({
            revisionId,
            bindings: bindings.filter((binding) => binding.binding.name !== removing),
        })
        onRevisionCommitted?.(result.revisionId)
        setRemoving(null)
    }
    // The dialog stays open with the reason when the save fails.
    const remove = async () => {
        if (removePending) return
        setRemovePending(true)
        setRemoveError(null)
        try {
            await saveWithoutRemoved()
        } catch (cause) {
            setRemoveError(
                cause instanceof Error ? cause.message : t("entityUi.agentSecrets.unableToRemove"),
            )
        } finally {
            setRemovePending(false)
        }
    }
    const closeRemove = () => {
        setRemoveError(null)
        setRemoving(null)
    }

    const notice = !canEditSecrets
        ? t("entityUi.agentSecrets.needPermission")
        : !committed
          ? t("entityUi.agentSecrets.saveAgentFirst")
          : dirty
            ? t("entityUi.agentSecrets.saveOrDiscardBeforeChanging")
            : null

    return (
        <div className="flex flex-col gap-2">
            {notice ? (
                <div className="rounded-lg border border-border-muted p-3 text-meta text-muted-foreground">
                    {notice}
                </div>
            ) : null}
            {loading ? (
                <div
                    role="status"
                    aria-busy
                    aria-label={t("entityUi.agentSecrets.loadingSecrets")}
                    className="flex flex-col gap-2"
                >
                    <ItemRowSkeleton />
                </div>
            ) : bindings.length === 0 ? (
                <SectionEmpty
                    actionDisabled={!canChange}
                    note={t("entityUi.agentSecrets.noSecretsAttachedNote")}
                >
                    {t("entityUi.agentSecrets.noSecretsAttached")}
                </SectionEmpty>
            ) : (
                bindings.map((binding) => {
                    const envVar = binding.binding.name
                    const secretName = isUserSecretBinding(binding)
                        ? ACCOUNT_COPY.userSecretRow
                        : (namesBySlug.get(secretKey(binding.secret)) ?? binding.secret.slug ?? "")
                    const requirement = requirements
                        ? requirementForItem(requirements, {
                              kinds: ["secret"],
                              slug: binding.secret.slug,
                              namespace: binding.secret.namespace ?? null,
                          })
                        : undefined
                    const status = requirement ? needsSetupStatus(requirement) : undefined
                    return (
                        // The row cuts long text at the end; the full text shows on hover.
                        <div
                            key={`${binding.secret.slug ?? "user"}-${envVar}`}
                            title={`${envVar}\n${secretName}`}
                        >
                            <ItemRow
                                descriptor={{
                                    name: envVar,
                                    description: secretName,
                                    mono: "",
                                    icon: <Vault size={14} />,
                                    avatarClassName: "bg-secondary text-muted-foreground",
                                    tags: [],
                                    typeLabel: "",
                                    subtitle: "",
                                }}
                                status={status}
                                disabled={!canChange}
                                onEdit={() => openAttach(envVar)}
                                onRemove={() => setRemoving(envVar)}
                            />
                        </div>
                    )
                })
            )}
            <RemoveFromAgentDialog
                open={removing !== null}
                name={removing ?? ""}
                body={t("entityUi.agentSecrets.removeAttachmentBody")}
                pending={removePending}
                error={removeError}
                onConfirm={() => void remove()}
                onCancel={closeRemove}
            />
        </div>
    )
}
