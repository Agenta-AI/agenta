import {useEffect} from "react"

import {httpStatusOf} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import providerKeyFormCatalog from "@agenta/i18n/catalogs/entityUi.providerKeyForm"

import {probeFailureText} from "./providerCardText"
import {StatusLine} from "./StatusLine"
import type {KeyCheckState} from "./useKeyCheck"

export interface KeyCheckLineProps {
    state: KeyCheckState
    onStop: () => void
    /** "refresh": the stored key fetched the list again, so the line under the list answers. */
    mode: "key" | "refresh"
    kind: string
    /** The provider's name, alone and inside a sentence ("the … endpoint"). */
    title: string
    sentenceTitle: string
    /** The form takes an address, which Agenta can refuse to call. */
    takesBaseUrl: boolean
    keyTyped: boolean
    onCheckAgain: () => void
    /** The rejected fields point to the text. */
    textId: string
}

/** The line under the credential fields: the check that runs, or what it answered. */
export const KeyCheckLine = ({
    state,
    onStop,
    mode,
    kind,
    title,
    sentenceTitle,
    takesBaseUrl,
    keyTyped,
    onCheckAgain,
    textId,
}: KeyCheckLineProps) => {
    const t = useT(providerKeyFormCatalog)
    // The detail of a failed check goes to the logs; the form says what it means.
    const failure = state.phase === "failed" ? state.error : undefined
    useEffect(() => {
        if (failure !== undefined)
            console.warn("[provider key check]", probeFailureText(failure, title))
    }, [failure, title])

    const again = {label: t("entityUi.providerKeyForm.checkAgain"), onSelect: onCheckAgain}
    switch (state.phase) {
        case "idle":
            return null
        case "stopped":
            return mode === "key" ? (
                <StatusLine tone="neutral" action={again}>
                    {t("entityUi.providerKeyForm.stopped")}
                </StatusLine>
            ) : null
        case "checking":
            return mode === "key" ? (
                <StatusLine
                    tone="progress"
                    action={{label: t("entityUi.providerKeyForm.stop"), onSelect: onStop}}
                >
                    {t("entityUi.providerKeyForm.checking", {provider: title})}
                </StatusLine>
            ) : null
        case "failed": {
            if (mode === "refresh") return null
            const refused = takesBaseUrl && httpStatusOf(state.error) === 422
            return (
                <StatusLine tone="warning" action={refused ? undefined : again}>
                    {refused
                        ? t("entityUi.providerKeyForm.addressRefused")
                        : t("entityUi.providerKeyForm.checkFailed")}
                </StatusLine>
            )
        }
        case "done": {
            const {credential, discovery} = state.result
            if (credential.status === "invalid")
                return (
                    <StatusLine tone="error" action={again} textId={textId}>
                        {t("entityUi.providerKeyForm.keyRejected", {provider: title})}
                    </StatusLine>
                )
            if (mode === "refresh") return null
            if (credential.status === "valid")
                return (
                    <StatusLine tone="success">
                        {discovery.status === "fetched"
                            ? t("entityUi.providerKeyForm.keyWorks", {
                                  count: discovery.models?.length ?? 0,
                              })
                            : t("entityUi.providerKeyForm.keyWorksNoList")}
                    </StatusLine>
                )
            if (discovery.status === "failed")
                return (
                    <StatusLine tone="warning" action={again}>
                        {t("entityUi.providerKeyForm.notReachedInTime", {provider: sentenceTitle})}
                    </StatusLine>
                )
            return (
                <StatusLine tone="neutral">
                    {kind === "custom" && discovery.status === "unsupported"
                        ? t("entityUi.providerKeyForm.noModelList")
                        : kind === "custom" && !keyTyped
                          ? t("entityUi.providerKeyForm.answeredWithoutKey")
                          : t("entityUi.providerKeyForm.noFreeCheck")}
                </StatusLine>
            )
        }
    }
}
