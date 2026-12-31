/**
 * Channels — brand marks and a decorative QR placeholder.
 *
 * The brand logos keep their real multi-colour fills (they are recognisable icons, not themed
 * chrome). The Agenta mark and the QR use `currentColor` / theme tokens so they flip with the
 * theme. The QR is a deterministic placeholder — it encodes nothing.
 */

import type {ChannelPlatform} from "./types"

export const SlackLogo = ({size = 20}: {size?: number}) => (
    <svg width={size} height={size} viewBox="0 0 127 127" aria-hidden="true">
        <path
            d="M27.2 80c0 7.3-5.9 13.2-13.2 13.2C6.7 93.2.8 87.3.8 80c0-7.3 5.9-13.2 13.2-13.2h13.2V80zm6.6 0c0-7.3 5.9-13.2 13.2-13.2 7.3 0 13.2 5.9 13.2 13.2v33c0 7.3-5.9 13.2-13.2 13.2-7.3 0-13.2-5.9-13.2-13.2V80z"
            fill="#E01E5A"
        />
        <path
            d="M47 27c-7.3 0-13.2-5.9-13.2-13.2C33.8 6.5 39.7.6 47 .6c7.3 0 13.2 5.9 13.2 13.2V27H47zm0 6.7c7.3 0 13.2 5.9 13.2 13.2 0 7.3-5.9 13.2-13.2 13.2H13.9C6.6 60.1.7 54.2.7 46.9c0-7.3 5.9-13.2 13.2-13.2H47z"
            fill="#36C5F0"
        />
        <path
            d="M99.9 46.9c0-7.3 5.9-13.2 13.2-13.2 7.3 0 13.2 5.9 13.2 13.2 0 7.3-5.9 13.2-13.2 13.2H99.9V46.9zm-6.6 0c0 7.3-5.9 13.2-13.2 13.2-7.3 0-13.2-5.9-13.2-13.2V13.8C66.9 6.5 72.8.6 80.1.6c7.3 0 13.2 5.9 13.2 13.2v33.1z"
            fill="#2EB67D"
        />
        <path
            d="M80.1 99.8c7.3 0 13.2 5.9 13.2 13.2 0 7.3-5.9 13.2-13.2 13.2-7.3 0-13.2-5.9-13.2-13.2V99.8h13.2zm0-6.6c-7.3 0-13.2-5.9-13.2-13.2 0-7.3 5.9-13.2 13.2-13.2h33.1c7.3 0 13.2 5.9 13.2 13.2 0 7.3-5.9 13.2-13.2 13.2H80.1z"
            fill="#ECB22E"
        />
    </svg>
)

export const TelegramLogo = ({size = 20}: {size?: number}) => (
    <svg width={size} height={size} viewBox="0 0 240 240" aria-hidden="true">
        <circle cx="120" cy="120" r="120" fill="#2AABEE" />
        <path
            d="M54 118c35-15 58-25 70-30 33-14 40-16 45-16 1 0 3 0 5 2 1 1 1 3 2 4v4c-2 19-10 65-14 86-2 9-5 12-8 12-7 1-12-4-19-9l-27-18c-12-8-4-12 3-19 2-2 33-30 33-33 0 0 0-2-1-2s-2 0-3 0c-1 0-23 14-64 41-6 4-12 6-17 6-5 0-16-3-24-6-10-3-17-5-16-10 0-3 4-6 11-9z"
            fill="#fff"
        />
    </svg>
)

/** A plain chat-bubble mark in WhatsApp green. */
export const WhatsAppLogo = ({size = 20}: {size?: number}) => (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2z" fill="#25D366" />
        <path
            d="M9.2 7.2c-.2-.5-.4-.5-.6-.5h-.5c-.2 0-.5.1-.7.3-.2.3-.9.9-.9 2.2s.9 2.5 1 2.7c.1.2 1.8 2.8 4.4 3.8 2.2.9 2.6.7 3.1.6.5 0 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.2-.2-.5-.3l-1.7-.8c-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1-.3-.1-1.1-.4-2-1.3-.8-.7-1.3-1.5-1.4-1.8-.2-.3 0-.4.1-.5l.4-.4.2-.4c.1-.2 0-.3 0-.4l-.9-2.1z"
            fill="#fff"
        />
    </svg>
)

/** The Discord mark in one colour, Discord blurple. */
export const DiscordLogo = ({size = 20}: {size?: number}) => (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <path
            d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.865-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .078-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"
            fill="#5865F2"
        />
    </svg>
)

/** A plain Teams mark: a white "T" on a Teams purple tile, with the people dots behind it. */
export const TeamsLogo = ({size = 20}: {size?: number}) => (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="19" cy="6.5" r="2.5" fill="#7B83EB" />
        <path d="M15.5 10H22a1 1 0 0 1 1 1v5a4 4 0 0 1-7.5 1.9z" fill="#7B83EB" />
        <circle cx="12.5" cy="5" r="3" fill="#5059C9" />
        <rect x="1" y="6" width="13" height="13" rx="2" fill="#4B53BC" />
        <path d="M4.5 9.5h6v1.8H8.4V16H6.6v-4.7H4.5z" fill="#fff" />
    </svg>
)

/** The Linear mark in one colour, Linear indigo. */
export const LinearLogo = ({size = 20}: {size?: number}) => (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <path
            d="M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z"
            fill="#5E6AD2"
        />
    </svg>
)

export const platformLogo = (platform: ChannelPlatform, size = 20) =>
    platform === "slack" ? (
        <SlackLogo size={size} />
    ) : platform === "whatsapp" ? (
        <WhatsAppLogo size={size} />
    ) : platform === "discord" ? (
        <DiscordLogo size={size} />
    ) : platform === "teams" ? (
        <TeamsLogo size={size} />
    ) : platform === "linear" ? (
        <LinearLogo size={size} />
    ) : (
        <TelegramLogo size={size} />
    )

export const AgentaMark = ({size = 20}: {size?: number}) => (
    <svg width={size} height={size} viewBox="0 0 171 140" fill="none" aria-hidden="true">
        <path
            fill="currentColor"
            d="M115.504 95.9335C115.221 98.4384 116.607 99.1695 118.671 98.2233C124.787 95.4184 149.253 82.6572 162.347 82.6572C166.663 82.6572 184.04 84.7181 149.838 117.918C121.062 145.85 113.265 139.835 111.236 137.807C105.889 132.459 108.817 117.798 109.715 110.453C110.039 107.807 109.134 106.985 106.571 108.131C83.5096 118.441 40.4169 140 16.5021 140C-29.3433 140 33.8427 64.9164 43.6743 52.9651C76.3083 13.2951 97.3726 0 109.234 0C130.713 0 121.893 39.2078 115.504 95.9335Z"
        />
    </svg>
)

/**
 * A deterministic, decorative QR block. It does NOT encode a real link — the connect flow shows
 * it beside the "Continue in Telegram" button as a visual placeholder until the backend mints a
 * real deep link.
 */
export const QrPlaceholder = () => {
    const cells: React.ReactNode[] = []
    let seed = 7
    const rnd = () => {
        seed = (seed * 9301 + 49297) % 233280
        return seed / 233280
    }
    for (let i = 0; i < 21 * 21; i++) {
        const x = i % 21
        const y = Math.floor(i / 21)
        const inFinder = (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13)
        let on: boolean
        if (inFinder) {
            const lx = x < 7 ? x : x - 14
            const ly = y < 7 ? y : y - 14
            on =
                lx === 0 ||
                ly === 0 ||
                lx === 6 ||
                ly === 6 ||
                (lx > 1 && lx < 5 && ly > 1 && ly < 5)
        } else {
            on = rnd() > 0.55
        }
        cells.push(
            <span
                key={i}
                style={{background: on ? "currentColor" : "transparent", borderRadius: 1}}
            />,
        )
    }
    return (
        <div
            aria-hidden="true"
            className="text-foreground"
            style={{
                display: "grid",
                gridTemplateColumns: "repeat(21,1fr)",
                gap: 1,
                width: "100%",
                height: "100%",
            }}
        >
            {cells}
        </div>
    )
}
