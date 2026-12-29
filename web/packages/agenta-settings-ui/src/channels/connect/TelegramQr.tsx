import {useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {GroupLabel, LoadingButton, PART} from "@agenta/ui/composed"
import {CheckIcon as Check, DownloadSimpleIcon as DownloadSimple} from "@agenta/ui/icons"
import {SkeletonBlock} from "@agenta/ui/ui"
import {Copy} from "@phosphor-icons/react"

import {useCopied} from "../CopyField"
import {platformLogo} from "../icons"
import {QrCode} from "../qr"

const QR_FILE = "telegram-agenta-qr.png"
const QR_FILE_SIZE = 480

const BOX = `flex flex-col items-center gap-2 rounded-md px-3 pb-3 pt-4 ${PART.ring}`

/** Draws the code's svg onto a white canvas and saves it as a PNG. */
const downloadQrPng = (svg: SVGSVGElement | null | undefined) => {
    if (!svg) return
    const source = new XMLSerializer().serializeToString(svg)
    const image = new Image()
    image.onload = () => {
        const canvas = document.createElement("canvas")
        canvas.width = QR_FILE_SIZE
        canvas.height = QR_FILE_SIZE
        const context = canvas.getContext("2d")
        if (!context) return
        context.fillStyle = "#fff"
        context.fillRect(0, 0, QR_FILE_SIZE, QR_FILE_SIZE)
        context.drawImage(image, 0, 0, QR_FILE_SIZE, QR_FILE_SIZE)
        const link = document.createElement("a")
        link.href = canvas.toDataURL("image/png")
        link.download = QR_FILE
        link.click()
    }
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`
}

const countdown = (ms: number) => {
    const seconds = Math.max(0, Math.round(ms / 1000))
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

/** The QR code of the one-time link, with Copy link and Download on its label. */
export const TelegramQr = ({
    url,
    handle,
    expiresAt,
}: {
    url: string
    handle: string
    expiresAt: number
}) => {
    const t = useT(channelsConnectCatalog, commonCatalog)
    const code = useRef<HTMLDivElement>(null)
    const {copied, copy} = useCopied()
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const interval = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(interval)
    }, [])
    const download = t("channels.connect.downloadQr")
    return (
        <div className="flex flex-col gap-1.5">
            <div className="flex min-w-0 items-center gap-1">
                <div className="min-w-0 flex-1" data-testid="channels-copy-telegram-link">
                    <GroupLabel
                        action={{
                            kind: "text",
                            label: copied ? t("common.copied") : t("channels.connect.copyLink"),
                            icon: copied ? <Check aria-hidden /> : <Copy aria-hidden />,
                            onSelect: () => void copy(url),
                        }}
                    >
                        {t("common.qrCode")}
                    </GroupLabel>
                </div>
                <LoadingButton
                    variant="ghost"
                    size="icon-compact"
                    className="size-control-xs shrink-0"
                    aria-label={download}
                    tooltip={download}
                    onClick={() => downloadQrPng(code.current?.querySelector("svg"))}
                >
                    <DownloadSimple aria-hidden className="size-3.5" />
                </LoadingButton>
            </div>
            <div className={BOX}>
                {/* Black on white in both themes, so every camera reads it. */}
                <div ref={code} className="relative flex rounded-md bg-white text-black">
                    <QrCode
                        value={url}
                        size={174}
                        label={t("channels.connect.qrLabel", {handle})}
                    />
                    <span className="absolute left-1/2 top-1/2 flex size-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-lg bg-white">
                        {platformLogo("telegram", 32)}
                    </span>
                </div>
                <p className="m-0 text-center text-meta font-normal text-muted-foreground">
                    {t("channels.connect.scanHint")}
                    <br />
                    <span className="tabular-nums">
                        {t("channels.connect.expiresIn", {time: countdown(expiresAt - now)})}
                    </span>
                </p>
            </div>
        </div>
    )
}

/** The shape of the code while the link is made. */
export const TelegramQrSkeleton = () => {
    const t = useT(commonCatalog)
    return (
        <div aria-busy className="flex flex-col gap-1.5">
            <GroupLabel>{t("common.qrCode")}</GroupLabel>
            <div className={BOX}>
                <SkeletonBlock shape="soft" className="size-43.5" />
                <div className="flex w-full flex-col items-center">
                    <span className="flex h-4 w-full items-center justify-center">
                        <SkeletonBlock className="h-2.5 w-60 max-w-full" />
                    </span>
                    <span className="flex h-4 items-center">
                        <SkeletonBlock className="h-2.5 w-24" />
                    </span>
                </div>
            </div>
        </div>
    )
}
