export * from "./SecretForm"

export {
    AgentSecretAttachmentModal,
    type AgentSecretAttachmentModalProps,
    type AgentSecretAttachmentResult,
    type AgentSecretAttachmentTarget,
} from "./AgentSecretAttachmentModal"
export {
    ENV_NAME,
    envBindingError,
    matchRequestedSecret,
    newSecretOwners,
    preserveAgentSecretEnvOverride,
    suggestedAgentSecretEnv,
    type AgentSecretRequestSeed,
    type EnvBindingError,
    type SecretOwner,
} from "./agentSecretRules"

export {OWNER_ICON, OWNER_ORDER, useConnectionsHeading, useOwnerWord} from "../accounts/ownerWords"
export {useAccountChoice} from "../accounts/useAccountChoice"
export {useItemAccount} from "../accounts/useItemAccount"

export {secretAttachView, type SecretAttachViewParams} from "./views/secretAttachView"
export {mcpSecretName, secretFormView, type SecretFormViewParams} from "./views/secretFormView"
export {SCOPE_OF_OWNER} from "../accounts/OwnerScopeField"
export {SecretFormDialog, type SecretFormDialogProps} from "./SecretFormDialog"
