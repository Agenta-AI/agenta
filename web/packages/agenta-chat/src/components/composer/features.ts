/** What a host turns on in the composer. A switch that is off removes the control, its menu row, its key and its handler. */
export interface ComposerFeatures {
    /** `+` Upload files / Add a folder, paste, drop, file cards. */
    attachments: boolean
    /** The mic and the recorder. */
    dictation: boolean
    /** The quote block. */
    quotes: boolean
    /** The Builder agent chip. */
    agentChip: boolean
    /** The model button and its menu, and `/model`. */
    modelPicker: boolean
    /** The `/` list and `+` Commands and skills. */
    slash: boolean
    /** The `@` list and `+` Mention a file. */
    mention: boolean
}

export const DEFAULT_COMPOSER_FEATURES: ComposerFeatures = {
    attachments: true,
    dictation: true,
    quotes: true,
    agentChip: true,
    modelPicker: true,
    slash: true,
    mention: true,
}

/** A host passes only the switches it turns off. */
export const resolveComposerFeatures = (
    overrides?: Partial<ComposerFeatures>,
): ComposerFeatures => ({
    ...DEFAULT_COMPOSER_FEATURES,
    ...overrides,
})
