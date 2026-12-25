/** The ChatGPT sign-in, drawn from its state; a story draws each one without a running sign-in. */
import {subscriptionProviderFamily, subscriptionProviderName} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import subscriptionSignInCatalog from "@agenta/i18n/catalogs/entityUi.subscriptionSignIn"
import subscriptionViewsCatalog from "@agenta/i18n/catalogs/entityUi.subscriptionViews"
import {Banner, ItemHero} from "@agenta/ui/composed"
import {PaneFooter} from "@agenta/ui/pane"
import {Badge, Button, SkeletonBlock} from "@agenta/ui/ui"
import {ArrowSquareOut, Check} from "@phosphor-icons/react"

import {ProviderMark} from "../ProviderMark"
import {StatusLine} from "../StatusLine"
import {countdownLabel, type PendingAttempt} from "../useSubscriptionSignIn"

export type SubscriptionSignInState =
    /** The code shows and the poll runs; `now` is the clock of the countdown. */
    | {
          phase: "waiting"
          attempt: Pick<PendingAttempt, "userCode" | "verificationUri" | "expiresAt">
          now: number
          copied: boolean
      }
    /** The sign-in starts, or it arrived and the vault refresh is on its way. */
    | {phase: "busy"}
    | {phase: "connected"}
    /** No sign-in runs. `lost`: the poll lost the last one. */
    | {phase: "idle"; lost: boolean}

export interface SubscriptionSignInCardProps {
    provider: string
    name: string
    state: SubscriptionSignInState
    error?: string | null
    onCopy: (code: string) => void
    onCancel: () => void
    onConnect: () => void
}

export const SubscriptionSignInCard = ({
    provider,
    name,
    state,
    error,
    onCopy,
    onCancel,
    onConnect,
}: SubscriptionSignInCardProps) => {
    const t = useT(subscriptionSignInCatalog, commonCatalog)
    const product = subscriptionProviderName(provider)
    const connected = state.phase === "connected"
    return (
        <>
            <ItemHero
                mark={<ProviderMark kind={subscriptionProviderFamily(provider)} size={40} />}
                title={name}
                status={
                    connected ? (
                        <Badge variant="success">
                            {t("entityUi.subscriptionSignIn.connectedStatus")}
                        </Badge>
                    ) : undefined
                }
                meta={
                    connected
                        ? t("entityUi.subscriptionSignIn.pickModel", {name: product})
                        : t("entityUi.subscriptionSignIn.runOnChatgpt")
                }
            />
            {state.phase === "idle" && state.lost ? (
                <Banner tone="warning">
                    {t("entityUi.subscriptionSignIn.lostTrack", {name: product})}
                </Banner>
            ) : null}
            {error ? (
                <Banner
                    tone="destructive"
                    actions={[{label: t("common.retry"), onSelect: onConnect}]}
                >
                    {error}
                </Banner>
            ) : null}
            <SignInStep state={state} name={name} onCopy={onCopy} onConnect={onConnect} />
            {state.phase === "waiting" ? (
                <PaneFooter>
                    <Button variant="ghost" onClick={onCancel}>
                        {t("entityUi.subscriptionSignIn.cancel")}
                    </Button>
                </PaneFooter>
            ) : null}
        </>
    )
}

const SignInStep = ({
    state,
    name,
    onCopy,
    onConnect,
}: Pick<SubscriptionSignInCardProps, "state" | "name" | "onCopy" | "onConnect">) => {
    const t = useT(subscriptionSignInCatalog, subscriptionViewsCatalog)
    switch (state.phase) {
        case "idle":
            return (
                <Button size="compact" className="self-start" onClick={onConnect}>
                    {t("entityUi.subscriptionSignIn.connectName", {name})}
                </Button>
            )
        case "connected":
            return (
                <Button variant="outline" size="compact" className="self-start" onClick={onConnect}>
                    {t("entityUi.subscriptionSignIn.signInAgain")}
                </Button>
            )
        case "busy":
            return (
                <div aria-busy className="flex flex-col gap-2">
                    <SkeletonBlock className="h-4 w-2/5" />
                    <SkeletonBlock shape="soft" className="h-26 w-full" />
                </div>
            )
        case "waiting": {
            const {attempt, now, copied} = state
            return (
                <div className="flex flex-col gap-2">
                    <StatusLine tone="progress">
                        {copied
                            ? t("entityUi.subscriptionViews.waitingToConfirm", {name})
                            : t("entityUi.subscriptionSignIn.waitingForSignIn")}
                    </StatusLine>
                    {copied ? (
                        <p className="m-0 text-meta text-muted-foreground">
                            {t("entityUi.subscriptionViews.waitingToConfirmBody", {name})}
                        </p>
                    ) : null}
                    <div className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-label">
                        <span className="text-foreground">
                            {t("entityUi.subscriptionSignIn.openChatgptEnterCode")}
                        </span>
                        <CopyLine
                            text={attempt.userCode}
                            copied={copied}
                            label={t("entityUi.subscriptionSignIn.copySignInCode")}
                            onCopy={() => onCopy(attempt.userCode)}
                        />
                        <span className="flex flex-wrap items-center gap-x-1.5 text-meta text-muted-foreground">
                            <a
                                href={attempt.verificationUri}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-sm text-foreground underline underline-offset-2 focus-ring"
                            >
                                {t("entityUi.subscriptionSignIn.openName", {
                                    name: subscriptionProviderName("chatgpt"),
                                })}
                                <ArrowSquareOut aria-hidden size={12} />
                            </a>
                            {attempt.expiresAt ? (
                                <span className="tabular-nums">
                                    {"· "}
                                    {t("entityUi.subscriptionSignIn.expiresIn", {
                                        time: countdownLabel(attempt.expiresAt, now),
                                    })}
                                </span>
                            ) : null}
                        </span>
                    </div>
                </div>
            )
        }
    }
}

/** A code or a command to copy; "Copy" turns into "Copied" in place. */
export const CopyLine = ({
    text,
    copied,
    label,
    onCopy,
}: {
    text: string
    copied: boolean
    label: string
    onCopy: () => void
}) => {
    const t = useT(subscriptionSignInCatalog)
    return (
        <div className="flex min-h-control min-w-0 items-center justify-between gap-2 rounded-md border border-solid border-border bg-background py-0.5 pl-2.5 pr-1">
            <code className="min-w-0 select-all truncate font-mono text-code-sm text-foreground">
                {text}
            </code>
            <Button
                size="xs"
                variant="ghost"
                aria-label={copied ? undefined : label}
                onClick={onCopy}
                className="shrink-0 text-muted-foreground"
            >
                {copied ? <Check aria-hidden /> : null}
                {copied
                    ? t("entityUi.subscriptionSignIn.copied")
                    : t("entityUi.subscriptionSignIn.copy")}
            </Button>
        </div>
    )
}
