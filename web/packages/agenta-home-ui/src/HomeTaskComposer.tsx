import {useRef, type ReactNode, type RefObject} from "react"

import {ChatComposer, type ComposerFeatures} from "@agenta/chat/components"
import type {useComposerAttachments} from "@agenta/chat/hooks"
import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {AgentPicker} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import composerCatalog from "@agenta/i18n/catalogs/home.composer"
import {RobotIcon as Robot} from "@agenta/ui/icons"
import {useIsPhone} from "@agenta/ui/phone"
import {cn, LIFT} from "@agenta/ui/styles"
import {Button, LiftSurface} from "@agenta/ui/ui"
import {XIcon} from "@phosphor-icons/react"

/** What the composer is for right now: running a task, or describing an agent to create. */
export type HomeComposerMode = "task" | "create"

/** What a bound template contributes to the dock. Structural, so hosts need not pass the whole
 * catalogue entry. */
export interface HomeComposerTemplate {
    name: string
    initials: string
    color: string
}

export interface HomeTaskComposerProps {
    /** The attachment engine (staging + uploads); the host owns its rollout flag and scope. */
    attachments: ReturnType<typeof useComposerAttachments>
    /** Start the task. Called only with a resolved agent. */
    onStart: (input: {agentId: string; text: string}) => void | Promise<void>
    /**
     * Pin the composer to one agent and drop the dock — an agent's own page already answers
     * "which agent", so naming it again under the input says nothing.
     */
    fixedAgentId?: string
    /** Placeholder override; a pinned host names the agent it is talking to. */
    placeholder?: string
    /** How far the editor may grow. A surface with a page under it wants a lower ceiling. */
    maxHeightClassName?: string
    /**
     * The bound agent, already resolved. The HOST owns the selection — it is what the list marks
     * too, so resolving it in both places is how the two stop agreeing.
     */
    agentId?: string | null
    /** A pick from the dock's own picker. Absent ⇒ the dock only names the agent. */
    onAgentChange?: (agentId: string) => void
    /**
     * `create` turns the same composer into "describe an agent": the dock names what is about to
     * be built and send creates instead of starting. A separate create composer beside this one
     * would be two inputs answering the same question in the same place.
     */
    mode?: HomeComposerMode
    /** Send, in create mode; resolving `false` puts the text back. Absent ⇒ no create here. */
    onCreate?: (input: {text: string}) => void | boolean | Promise<void | boolean>
    /**
     * A send is in flight — creating an agent, or opening the session — and the page has not
     * moved yet. Without it, the moment between pressing send and arriving somewhere was silent.
     */
    sending?: boolean
    /**
     * Leave what is bound for a blank create — the picker's footer "New agent" row, and the ✕ on
     * a bound template. The composer is never aimed at nothing, so this is the only way out of a binding.
     */
    onClear?: () => void
    /** A template the composer is building from — named in the dock like an agent is. */
    template?: HomeComposerTemplate | null
    /** The input itself, for a host that needs to put the caret in it (switching to create). */
    inputRef?: RefObject<RichChatInputHandle | null>
    /**
     * Offer dictation. OFF by default: this composer is shared, and a mic on a surface that never
     * asked for one is a control its host cannot explain.
     */
    voice?: boolean
    /** Seeds the input once, on mount. */
    initialMarkdown?: string
    /** The input's plain text on every edit, for a host that keeps a draft. */
    onChange?: (text: string) => void
    /** Drop the dock, for a host where the composer is aimed at nothing to name or pick. */
    hideDock?: boolean
    /**
     * Mark create mode with the sweeping ring. ON by default, as Home wants; a host that sets the
     * composer among other form fields turns it off so the box keeps a plain border like theirs.
     */
    ring?: boolean
}

/** Home sends a task to an agent: files and dictation, no chat-only parts. */
const HOME_FEATURES: Partial<ComposerFeatures> = {
    quotes: false,
    agentChip: false,
    modelPicker: false,
    slash: false,
    mention: false,
}
const HOME_FEATURES_NO_MIC: Partial<ComposerFeatures> = {...HOME_FEATURES, dictation: false}

/** What the composer is aimed at, named under the input. One shape for an agent and a template —
 * only the tile differs, and two copies of this row is how they stop matching. */
const DockLabel = ({
    tile,
    name,
    onClear,
    clearLabel,
}: {
    tile: ReactNode
    name: string
    onClear?: () => void
    clearLabel?: string
}) => (
    <>
        <span className="flex min-w-0 items-center gap-1.5 pl-1 text-meta text-foreground">
            {tile}
            <span className={cn("min-w-0 truncate", LIFT.meta)}>{name}</span>
        </span>
        {onClear ? (
            <Button
                variant="ghost"
                size="icon"
                className="ml-auto size-5"
                aria-label={clearLabel}
                onClick={onClear}
            >
                <XIcon size={13} />
            </Button>
        ) : null}
    </>
)

/**
 * Home's primary action: describe a task, aim it at an agent, send.
 *
 * Which agent it is aimed at is picked in a dock under the input — the app's one AgentPicker,
 * beside the thing it changes. The list below binds too, but a name that only READ as text gave
 * no sign it could change, and people clicked it, found nothing, and assumed a bug. The send
 * button stays where it always is — that affordance is the one the rest of the app teaches.
 *
 * Two modes, one input. `task` runs work with an agent that exists; `create` describes one to
 * make. Create used to live inside a picker as a hidden option, which meant send did two different
 * things depending on a selection you could not see — here the mode is visible in the dock.
 *
 * NOTE: the create-mode ring animates through `animate-composer-ring`/`animate-composer-ring-in`,
 * whose keyframes are the HOST's (this package ships no CSS and has no motion dependency). A host
 * without them renders a still ring, silently.
 */
export const HomeTaskComposer = ({
    attachments,
    onStart,
    fixedAgentId,
    placeholder,
    maxHeightClassName,
    agentId,
    onAgentChange,
    mode = "task",
    onCreate,
    sending,
    onClear,
    template,
    inputRef,
    voice: voiceEnabled = false,
    initialMarkdown,
    onChange,
    hideDock,
    ring = true,
}: HomeTaskComposerProps) => {
    const t = useT(composerCatalog)
    const phone = useIsPhone()
    const effectiveAgentId = fixedAgentId ?? agentId ?? null
    const creating = mode === "create"
    const ringed = creating && ring

    const ownInputRef = useRef<RichChatInputHandle | null>(null)
    const dockRef = useRef<HTMLDivElement>(null)
    // No agent bound and nothing to create: the composer is off, and the hint says the next step.
    const needsAgent = !creating && !effectiveAgentId
    const richInputRef = inputRef ?? ownInputRef

    // A blank create cannot be cleared: the composer always sends somewhere, and "aimed at
    // nothing" is not a state it can be in. Binding one of the rows below is what replaces it. A
    // template IS clearable, because clearing it lands back on that blank create.
    const dock = hideDock ? null : template ? (
        <DockLabel
            tile={
                <span
                    className="flex size-5 shrink-0 items-center justify-center rounded-control-sm text-caption font-medium text-white"
                    style={{background: template.color}}
                >
                    {template.initials}
                </span>
            }
            name={template.name}
            onClear={onClear}
            clearLabel={t("home.composer.clearTemplate")}
        />
    ) : fixedAgentId ? null : (
        // The app's one AgentPicker, not a label. A name that only READ as text gave no sign it
        // could change, and the change lived in a list a screen's height away — people clicked the
        // name, found nothing, and assumed a bug. Creating is the picker's own footer row rather
        // than an ✕ on the chip: a close control that quietly opened a new mode was a second hidden
        // affordance.
        //
        // The same picker while CREATING, with nothing bound: "New agent" is a state you can leave
        // by choosing an agent, and a dock that stopped being a dropdown there made it look like
        // the only way out was the list below.
        <AgentPicker
            trigger="pill"
            value={creating ? null : effectiveAgentId}
            placeholder={t("home.composer.newAgent")}
            onChange={(id) => onAgentChange?.(id)}
            disabled={!onAgentChange}
            onCreateAgent={creating ? undefined : onClear}
            triggerAriaLabel={t("home.composer.agent")}
            // The dock is already a surface; a filled pill on it is a box within a box.
            triggerClassName="bg-transparent px-1 hover:bg-accent"
        />
    )

    return (
        <LiftSurface phone={phone}>
            <div className="relative flex flex-col">
                {needsAgent && onAgentChange && !hideDock && !fixedAgentId ? (
                    // STATE-01: one next step above the off composer; no sentence repeats it.
                    <div data-composer-inset="" className="mb-2 flex items-center">
                        <Button
                            size="xs"
                            variant="outline"
                            // Opens the dock's own agent list, the one place an agent is chosen.
                            onClick={() => dockRef.current?.querySelector("button")?.click()}
                        >
                            <Robot size={12} aria-hidden />
                            {t("home.composer.chooseAgent")}
                        </Button>
                    </div>
                ) : null}
                {/* Lifted, so the dock behind it stays behind it. The ring lives HERE and not around
                    the whole thing: it marks the box you are typing in, and sweeping the dock too made
                    it read as a border on the pair. */}
                <div
                    className={
                        ringed ? "relative z-10 box-border rounded-[9px] p-px" : "relative z-10"
                    }
                >
                    {ringed ? (
                        // A conic sweep behind the composer's own border, clipped to its radius.
                        <div className="animate-composer-ring-in pointer-events-none absolute inset-0 overflow-hidden rounded-[9px]">
                            <div
                                className="animate-composer-ring absolute left-1/2 top-1/2 w-[170%] pb-[170%]"
                                style={{
                                    background:
                                        "conic-gradient(from 0deg, transparent 0 58%, color-mix(in oklab, var(--foreground) 50%, transparent) 80%, transparent 100%)",
                                }}
                            />
                        </div>
                    ) : null}
                    {/* Opaque, so the sweep behind it shows only as the 1px rim the padding leaves —
                        a composer you can read the animation through is a distraction, not a border. */}
                    <div
                        className={
                            ringed
                                ? "relative flex flex-col overflow-hidden rounded-lg bg-background"
                                : "relative flex flex-col"
                        }
                    >
                        <ChatComposer
                            inputRef={richInputRef}
                            features={voiceEnabled ? HOME_FEATURES : HOME_FEATURES_NO_MIC}
                            sending={sending}
                            onSubmit={async (text) => {
                                // `RichChatInput` neither awaits nor catches this, so a rejecting host
                                // would surface as an unhandled rejection and nothing else. Both hosts
                                // report their own failures; this only stops the rejection escaping.
                                try {
                                    if (creating) {
                                        if ((await onCreate?.({text})) === false) {
                                            await richInputRef.current?.setMarkdown(text)
                                        }
                                        return
                                    }
                                    if (!effectiveAgentId) return
                                    await onStart({agentId: effectiveAgentId, text})
                                } catch (error) {
                                    console.error(
                                        "[HomeTaskComposer] the send did not complete",
                                        error,
                                    )
                                }
                            }}
                            attachments={attachments}
                            placeholder={
                                placeholder ??
                                (creating
                                    ? t("home.composer.createPlaceholder")
                                    : t("home.composer.taskPlaceholder"))
                            }
                            initialMarkdown={initialMarkdown}
                            onChange={onChange}
                            disabled={needsAgent}
                            maxHeightClassName={maxHeightClassName}
                            // While the ring runs it is the border; the shell's edge would cover it.
                            className={
                                ringed
                                    ? "[&_.ag-composer-shell]:border-transparent [&_.ag-composer-shell]:shadow-none"
                                    : undefined
                            }
                        />
                    </div>
                </div>
                {/* Docked under the composer, 1px wider on each side so its edges meet the composer's outer edge. */}
                {dock ? (
                    <div
                        ref={dockRef}
                        className="-mt-6 flex items-center gap-2 rounded-b-lg border border-t-0 border-solid border-border-muted bg-transparent px-2.5 pb-1 pt-7"
                    >
                        {dock}
                    </div>
                ) : null}
            </div>
        </LiftSurface>
    )
}
