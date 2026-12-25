/**
 * The Claude token: three steps, and Connect in the footer, on only for a setup token
 * (`sk-ant-oat…`). A connected subscription shows its status and "Replace token". For an
 * organization's subscription the view also offers "Projects that can use it": a new connection is
 * created with them, and on a saved one the footer saves a changed choice.
 */
import {subscriptionConnectionFor} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import subscriptionSignInCatalog from "@agenta/i18n/catalogs/entityUi.subscriptionSignIn"
import {ItemHero} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {Badge, Button} from "@agenta/ui/ui"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"

import {ProviderMark} from "../ProviderMark"
import {SubscriptionTokenSteps} from "../SubscriptionTokenSteps"
import {useOrganizationProjectsDraft} from "../useOrganizationProjectsDraft"
import {useSubscriptionToken} from "../useSubscriptionToken"

import type {ProviderOwnerScope} from "./providerOwners"
import {SubscriptionProjectsBlock} from "./SubscriptionProjectsBlock"
import type {SubscriptionViewParams} from "./subscriptionViews"
import {useProviderRequest} from "./useProviderRequest"
import {useSubscriptionOwner} from "./useSubscriptionOwner"

const SubscriptionTokenViewBody = ({params}: ViewProps<SubscriptionViewParams>) => {
    const {owner, picker} = useSubscriptionOwner()
    useProviderRequest(params.request)
    return (
        <PaneBody>
            {picker}
            <TokenForm key={owner.kind} params={params} owner={owner} />
        </PaneBody>
    )
}

const TokenForm = ({
    params,
    owner,
}: {
    params: SubscriptionViewParams
    owner: ProviderOwnerScope
}) => {
    const t = useT(subscriptionSignInCatalog, providerListCatalog)
    const connection =
        (params.connectionId
            ? owner.connections.find((candidate) => candidate.id === params.connectionId)
            : subscriptionConnectionFor([...owner.connections], params.provider)) ?? null
    const organization = owner.kind === "organization" ? owner.organization : null
    const editProjects = !!organization && !organization.readOnly
    const draft = useOrganizationProjectsDraft({
        connection,
        enabled: editProjects,
        organizationName: organization?.name,
    })
    const token = useSubscriptionToken({
        provider: params.provider,
        connection,
        scope: owner.kind,
        projects: organization ? draft.projects : undefined,
        organizationName: organization?.name,
    })
    const {name, connected} = token
    useViewTitle(name)

    const typed = token.value.trim() !== ""
    const projectsOnly = !typed && draft.changed
    useViewForm({
        dirty: typed || draft.changed,
        blocked:
            projectsOnly || token.canSubmit || token.checking
                ? null
                : t("entityUi.subscriptionSignIn.blockToken"),
        leaveDescription: t("entityUi.providerList.formLeaveDescription"),
        saveLabel: projectsOnly
            ? t("entityUi.providerList.saveConnection")
            : t("entityUi.subscriptionSignIn.connect"),
        // The token field and the projects block say why a save failed.
        save: async () => {
            if (typed && !(await token.submit())) return "stay"
            return (await draft.apply()) ? true : "stay"
        },
        // A ready token has nothing to connect; only a changed project choice saves.
        actionRow: connected && !draft.changed ? false : undefined,
        cancel: token.replacing ? token.reset : undefined,
    })

    return (
        <>
            <ItemHero
                mark={<ProviderMark kind="anthropic" size={40} />}
                title={name}
                status={
                    token.ready ? (
                        <Badge variant="success">
                            {t("entityUi.subscriptionSignIn.connectedStatus")}
                        </Badge>
                    ) : undefined
                }
                meta={
                    token.ready
                        ? t("entityUi.subscriptionSignIn.pickModel", {name})
                        : t("entityUi.subscriptionSignIn.runOnClaude")
                }
            />
            {connected ? (
                <Button
                    variant="outline"
                    size="compact"
                    className="self-start"
                    onClick={token.replace}
                >
                    {t("entityUi.subscriptionSignIn.replaceToken")}
                </Button>
            ) : (
                <SubscriptionTokenSteps token={token} />
            )}
            {editProjects && organization ? (
                <SubscriptionProjectsBlock organization={organization} draft={draft} />
            ) : null}
        </>
    )
}

export default SubscriptionTokenViewBody
