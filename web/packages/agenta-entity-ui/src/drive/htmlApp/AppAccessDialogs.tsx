/** The question an app's file call raises, and the "File access…" setting. */
import {useState} from "react"

import type {AppAccess} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveAppCatalog from "@agenta/i18n/catalogs/entityUi.driveApp"
import {ChoiceSwitch, type ChoiceSwitchOption} from "@agenta/ui/composed"
import {PencilSimpleIcon} from "@agenta/ui/icons"
import {PaneDialog, useIsPanePhone} from "@agenta/ui/pane"
import {Button, cn} from "@agenta/ui/ui"
import {EyeIcon, ProhibitIcon} from "@phosphor-icons/react"

/** The level's name and what it lets the app do, as catalog keys. */
export const ACCESS_TEXT = {
    none: {label: "entityUi.driveApp.accessNone", help: "entityUi.driveApp.helpNone"},
    read: {label: "entityUi.driveApp.accessRead", help: "entityUi.driveApp.helpRead"},
    "read-write": {label: "entityUi.driveApp.accessEdit", help: "entityUi.driveApp.helpEdit"},
} as const satisfies Record<AppAccess, {label: string; help: string}>

const ACCESS_ICON = {
    none: <ProhibitIcon aria-hidden />,
    read: <EyeIcon aria-hidden />,
    "read-write": <PencilSimpleIcon aria-hidden />,
} as const satisfies Record<AppAccess, React.ReactNode>

/** The levels side by side, and one line on the chosen one. */
function AccessChoice({
    value,
    levels,
    onChange,
}: {
    /** Null: nothing is chosen yet. */
    value: AppAccess | null
    levels: readonly AppAccess[]
    onChange: (next: AppAccess) => void
}) {
    const t = useT(driveAppCatalog)
    const phone = useIsPanePhone()
    const choices = levels.map(
        (level): ChoiceSwitchOption<AppAccess> => ({
            value: level,
            label: t(ACCESS_TEXT[level].label),
            icon: ACCESS_ICON[level],
        }),
    )
    return (
        <div className={cn("flex flex-col", phone ? "gap-4 pt-2" : "gap-2")}>
            <ChoiceSwitch
                aria-label={t("entityUi.driveApp.fileAccess")}
                value={value}
                choices={choices}
                onChange={onChange}
            />
            {/* The line keeps its height while nothing is chosen. */}
            <p aria-live="polite" className="m-0 min-h-[1lh] text-meta text-muted-foreground">
                {value ? t(ACCESS_TEXT[value].help) : null}
            </p>
        </div>
    )
}

export interface AccessQuestionProps {
    open: boolean
    appName: string
    /** The app's folder, by name. */
    folder: string
    /** "change" also offers read alone. */
    need: "read" | "change"
    /** The app also asks to change files, and nobody can here. */
    writeUnavailable: boolean
    /** "none": Don't allow, which Escape answers too. */
    onAnswer: (answer: AppAccess) => void
}

const QUESTION_LEVELS: readonly AppAccess[] = ["read", "read-write"]

/** "Let X read files in reports?", or change them. */
export function AccessQuestion({
    open,
    appName,
    folder,
    need,
    writeUnavailable,
    onAnswer,
}: AccessQuestionProps) {
    const t = useT(driveAppCatalog)
    const [level, setLevel] = useState<AppAccess>(need === "change" ? "read-write" : "read")
    return (
        <PaneDialog
            open={open}
            // The app asks by itself, so the chat beside the pane stays usable.
            modal={false}
            onClose={() => onAnswer("none")}
            title={t(
                need === "change"
                    ? "entityUi.driveApp.letAppChange"
                    : "entityUi.driveApp.letAppRead",
                {app: appName, dir: folder},
            )}
            description={t(
                writeUnavailable
                    ? "entityUi.driveApp.trustNoteReadOnlyFolder"
                    : "entityUi.driveApp.trustNote",
            )}
            testId="app-access-question"
            footer={
                <>
                    <Button variant="ghost" onClick={() => onAnswer("none")}>
                        {t("entityUi.driveApp.dontAllow")}
                    </Button>
                    <Button onClick={() => onAnswer(level)}>{t("entityUi.driveApp.allow")}</Button>
                </>
            }
        >
            {need === "change" ? (
                <AccessChoice value={level} levels={QUESTION_LEVELS} onChange={setLevel} />
            ) : null}
        </PaneDialog>
    )
}

export interface AccessSettingProps {
    open: boolean
    appName: string
    /** The app's folder, by name. */
    folder: string
    /** Null: never answered, so nothing is chosen and Save is off. */
    current: AppAccess | null
    /** Off: no Edit choice. */
    canWrite: boolean
    onCancel: () => void
    onSave: (level: AppAccess) => void
}

const ALL_LEVELS: readonly AppAccess[] = ["none", "read", "read-write"]
const READ_LEVELS: readonly AppAccess[] = ["none", "read"]

/** More › File access…: what the app may do, narrow to wide. */
export function AccessSetting({
    open,
    appName,
    folder,
    current,
    canWrite,
    onCancel,
    onSave,
}: AccessSettingProps) {
    const t = useT(driveAppCatalog)
    const [level, setLevel] = useState(current)
    const phone = useIsPanePhone()
    const buttons = [
        <Button key="cancel" variant="ghost" onClick={onCancel}>
            {t("entityUi.driveApp.cancel")}
        </Button>,
        <Button key="save" disabled={level === null} onClick={() => level && onSave(level)}>
            {t("entityUi.driveApp.save")}
        </Button>,
    ]
    return (
        <PaneDialog
            open={open}
            onClose={onCancel}
            title={t("entityUi.driveApp.fileAccessFor", {app: appName})}
            description={t("entityUi.driveApp.whatAppMayDo", {dir: folder})}
            testId="app-access-setting"
            // A sheet stacks its buttons from the bottom up; Save is the lowest.
            footer={phone ? buttons.reverse() : buttons}
        >
            <AccessChoice
                value={level}
                levels={canWrite ? ALL_LEVELS : READ_LEVELS}
                onChange={setLevel}
            />
        </PaneDialog>
    )
}
