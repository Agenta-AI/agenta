import {useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsApiKeysTabCatalog from "@agenta/i18n/catalogs/settings.apiKeysTab"
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@agenta/ui/ui"

/** A new key, shown once: the secret, what it acts as, and a copy. */
export const KeyRevealDialog = ({
    secret,
    title,
    facts,
    onClose,
}: {
    secret: string | null
    title: string
    /** Lines under the key: whom it acts as, and when it stops working. */
    facts: string[]
    onClose: () => void
}) => {
    const t = useT(commonCatalog, settingsApiKeysTabCatalog)
    const [copied, setCopied] = useState(false)
    const [copyError, setCopyError] = useState<string | null>(null)

    const close = () => {
        setCopied(false)
        setCopyError(null)
        onClose()
    }

    return (
        <Dialog
            open={Boolean(secret)}
            onOpenChange={(next) => {
                if (!next) close()
            }}
        >
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>
                        {t("settings.apiKeysTab.revealDescription")}
                    </DialogDescription>
                </DialogHeader>
                <p className="m-0 break-all rounded-md border border-solid border-border bg-muted px-3 py-2 text-code-sm">
                    {secret}
                </p>
                <div className="flex flex-col gap-1 text-meta text-muted-foreground">
                    {facts.map((fact) => (
                        <p key={fact} className="m-0">
                            {fact}
                        </p>
                    ))}
                </div>
                {copyError ? (
                    <p role="alert" className="text-destructive m-0 text-meta">
                        {copyError}
                    </p>
                ) : null}
                <DialogFooter>
                    <Button variant="outline" onClick={close}>
                        {t("common.done")}
                    </Button>
                    <Button
                        onClick={async () => {
                            if (!secret) return
                            // `navigator.clipboard` is undefined outside a secure context;
                            // an optional chain would report success on a key shown once.
                            try {
                                await navigator.clipboard.writeText(secret)
                                setCopyError(null)
                                setCopied(true)
                            } catch {
                                setCopyError(t("settings.apiKeysTab.copyError"))
                            }
                        }}
                    >
                        {copied ? t("common.copied") : t("settings.apiKeysTab.copyKey")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
