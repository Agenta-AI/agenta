import {Fragment, useEffect, useState} from "react"

import {richText, useT} from "@agenta/i18n"
import subscriptionSignInCatalog from "@agenta/i18n/catalogs/entityUi.subscriptionSignIn"
import {SecretField} from "@agenta/ui/composed"
import {cn, Field} from "@agenta/ui/ui"
import {copyToClipboard} from "@agenta/ui/utils"

import type {SubscriptionTokenState} from "./useSubscriptionToken"
import {CopyLine} from "./views/SubscriptionSignInCard"

const SETUP_COMMAND = "claude setup-token"
const CLAUDE_CODE_SETUP_URL = "https://docs.anthropic.com/en/docs/claude-code/setup"

const CopyCommand = () => {
    const t = useT(subscriptionSignInCatalog)
    const [copied, setCopied] = useState(false)
    useEffect(() => {
        if (!copied) return
        const timer = window.setTimeout(() => setCopied(false), 2000)
        return () => window.clearTimeout(timer)
    }, [copied])
    return (
        <CopyLine
            text={SETUP_COMMAND}
            copied={copied}
            label={t("entityUi.subscriptionSignIn.copyCommand")}
            // A refused clipboard falls back to a selection copy; "Copied" shows only on success.
            onCopy={() => void copyToClipboard(SETUP_COMMAND).then(setCopied)}
        />
    )
}

/** The API's sentences quote commands in backticks; show those as code. */
const WithCode = ({text}: {text: string}) => (
    <>
        {text.split("`").map((part, index) =>
            index % 2 ? (
                <code key={index} className="font-mono">
                    {part}
                </code>
            ) : (
                <Fragment key={index}>{part}</Fragment>
            ),
        )}
    </>
)

/** The label of a group in a form: 24px. */
const STEP = "flex min-h-6 items-center text-label font-medium text-foreground"

/** The three steps that turn `claude setup-token` into a stored token. */
export const SubscriptionTokenSteps = ({token}: {token: SubscriptionTokenState}) => {
    const t = useT(subscriptionSignInCatalog)
    return (
        <ol className="m-0 flex list-none flex-col p-0">
            <li className="flex flex-col gap-1.5">
                <span className={STEP}>1 {t("entityUi.subscriptionSignIn.runCommand")}</span>
                <CopyCommand />
                <span className="mt-2.5 text-meta font-normal text-muted-foreground">
                    {richText(t("entityUi.subscriptionSignIn.youNeedInstalled"), {
                        link: (text) => (
                            <a
                                href={CLAUDE_CODE_SETUP_URL}
                                target="_blank"
                                rel="noreferrer"
                                className="rounded-sm text-foreground underline underline-offset-2 focus-ring"
                            >
                                {text}
                            </a>
                        ),
                    })}
                </span>
            </li>
            <li className={cn(STEP, "mt-4")}>
                2 {t("entityUi.subscriptionSignIn.signInToClaude")}
            </li>
            <li className="mt-2">
                <Field
                    label={`3 ${t("entityUi.subscriptionSignIn.pasteTokenPrints")}`}
                    tooltip={t("entityUi.subscriptionSignIn.tokenWorksOneYear")}
                    error={token.error ? <WithCode text={token.error} /> : undefined}
                >
                    <SecretField
                        singleLine
                        placeholder="sk-ant-oat01-…"
                        value={token.value}
                        disabled={token.checking}
                        onChange={token.onChange}
                    />
                </Field>
            </li>
        </ol>
    )
}
