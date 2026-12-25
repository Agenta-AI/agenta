import {useCallback, useEffect, useRef, useState} from "react"

import {isLocalDraftId} from "@agenta/entities/shared"
import {
    discardLocalServerDataAtom,
    getWorkflowCommitCallbacks,
    registerWorkflowCommitCallbacks,
    workflowDraftAtomFamily,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import panelsCatalog from "@agenta/i18n/catalogs/playground.panels"
import {playgroundController} from "@agenta/playground"
import {cn} from "@agenta/ui/styles"
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    Button,
    Sheet,
    SheetContent,
    SheetHeader,
} from "@agenta/ui/ui"
import {ArrowsInSimple, ArrowsOutSimple, CaretDownIcon, CaretUpIcon} from "@phosphor-icons/react"
import {atom, useStore, type Getter} from "jotai"

import {DrawerTitle} from "./DrawerTitle"
import {EditableRevisionDrawerBody} from "./EditableRevisionDrawerBody"
import type {EditableRevisionDrawerProps} from "./types"

/** A changed revision, or a local copy of a saved one; a new template entity once it changes. */
const hasUnsavedEdits = (get: Getter, entityId: string) => {
    // A new entity from a template has no saved side, so it reads dirty: only an edit counts.
    if (get(workflowMolecule.selectors.isEphemeral(entityId))) {
        return get(workflowDraftAtomFamily(entityId)) !== null
    }
    if (get(workflowMolecule.selectors.isDirty(entityId))) return true
    return isLocalDraftId(entityId)
}

/** Edits that a close or a switch would lose, across the drawer's playground state. */
export const drawerHasUnsavedEditsAtom = atom((get) =>
    get(playgroundController.selectors.nodes()).some(({entityId}) =>
        hasUnsavedEdits(get, entityId),
    ),
)

type Pending = {kind: "close"} | {kind: "navigate"; revisionId: string}

/**
 * One workflow revision in a right-side drawer that edits it: the config with Commit (Create for
 * an unsaved local revision), the details, and Test, which shows the host's test pane beside the
 * config. The host owns the open state, the URL and every other write (Deploy, Revert).
 *
 * The drawer owns the playground state while it is open (see `useDrawerPlaygroundSession`).
 */
export const EditableRevisionDrawer = ({
    revisionId,
    kind,
    onClose,
    navigationIds = [],
    onNavigate,
    actions,
    configActions,
    renderRuns,
    canCommit = true,
    canDeploy = false,
    onCommitted,
    onRefinePrompt,
    defaultTesting = false,
    playground = true,
}: EditableRevisionDrawerProps) => {
    const t = useT(panelsCatalog)
    const store = useStore()
    // Shown from inside the commit: switching after it clears the draft leaves the form on old text.
    const [committedId, setCommittedId] = useState<string | null>(null)
    // The last revision drawn, kept while the sheet slides out after a close.
    const [lastId, setLastId] = useState(revisionId)
    // State adjusted during render (React's pattern for props that change): no ref writes here.
    // A new requested revision replaces the one a commit showed, whichever revision it is.
    if (revisionId && revisionId !== lastId) {
        setLastId(revisionId)
        if (committedId) setCommittedId(null)
    }
    if (committedId && revisionId === committedId) setCommittedId(null)
    const shownId = committedId ?? revisionId ?? lastId
    const currentIdRef = useRef(shownId)
    useEffect(() => {
        currentIdRef.current = shownId
    }, [shownId])

    // One callback slot for the app: chain the one before and restore it on close.
    useEffect(() => {
        const previous = getWorkflowCommitCallbacks().onNewRevision
        registerWorkflowCommitCallbacks({
            onNewRevision: async (result, params) => {
                if (result.revisionId === currentIdRef.current) {
                    setCommittedId(result.newRevisionId)
                }
                await previous?.(result, params)
            },
        })
        return () => registerWorkflowCommitCallbacks({onNewRevision: previous})
    }, [])
    const [testingOn, setTesting] = useState(defaultTesting)
    // Without the playground state there is nothing to test with.
    const testing = playground && testingOn
    const [pending, setPending] = useState<Pending | null>(null)

    const index = shownId ? navigationIds.indexOf(shownId) : -1
    const previousId = index > 0 ? navigationIds[index - 1] : undefined
    const nextId = index >= 0 ? navigationIds[index + 1] : undefined

    const act = useCallback(
        (next: Pending) => {
            if (next.kind === "close") {
                // Off the playground nothing else clears a local draft when the drawer closes.
                if (!playground && shownId && isLocalDraftId(shownId)) {
                    store.set(discardLocalServerDataAtom, shownId)
                }
                onClose()
                return
            }
            // The edits of the revision being left go, as they would on a close.
            if (shownId) {
                if (isLocalDraftId(shownId)) store.set(discardLocalServerDataAtom, shownId)
                else store.set(workflowMolecule.actions.discard, shownId)
            }
            onNavigate?.(next.revisionId)
        },
        [onClose, onNavigate, playground, shownId, store],
    )

    const request = useCallback(
        (next: Pending) => {
            // Off the playground its nodes are the page's: only the shown revision counts.
            const unsaved = playground
                ? store.get(drawerHasUnsavedEditsAtom)
                : shownId !== null && hasUnsavedEdits((target) => store.get(target), shownId)
            if (unsaved) setPending(next)
            else act(next)
        },
        [act, playground, shownId, store],
    )

    const testLabel =
        kind === "evaluator" ? t("playground.panels.testEvaluator") : t("playground.panels.testApp")

    return (
        <>
            <Sheet
                open={revisionId !== null}
                onOpenChange={(open) => (open ? undefined : request({kind: "close"}))}
            >
                <SheetContent
                    side="right"
                    aria-describedby={undefined}
                    data-testid="editable-revision-drawer"
                    // The drawer renders outside the page: this gives its editors the playground's font.
                    data-playground
                    className={cn(
                        "overflow-hidden max-sm:inset-0 max-sm:w-full max-sm:rounded-none sm:max-w-none",
                        testing ? "sm:w-[min(1600px,94vw)]" : "sm:w-[min(1100px,92vw)]",
                    )}
                >
                    {shownId ? (
                        <>
                            <SheetHeader className="border-0 border-b border-solid border-border py-2.5">
                                {/* On a phone the title takes its own row above the buttons. */}
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <div className="min-w-0 max-sm:basis-full sm:flex-1">
                                        <DrawerTitle revisionId={shownId} kind={kind} />
                                    </div>
                                    {navigationIds.length > 1 ? (
                                        <>
                                            <Button
                                                variant="ghost"
                                                size="icon-sm"
                                                aria-label={t("playground.panels.previousRevision")}
                                                disabled={!previousId}
                                                onClick={() =>
                                                    previousId &&
                                                    request({
                                                        kind: "navigate",
                                                        revisionId: previousId,
                                                    })
                                                }
                                            >
                                                <CaretUpIcon />
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                size="icon-sm"
                                                aria-label={t("playground.panels.nextRevision")}
                                                disabled={!nextId}
                                                onClick={() =>
                                                    nextId &&
                                                    request({kind: "navigate", revisionId: nextId})
                                                }
                                            >
                                                <CaretDownIcon />
                                            </Button>
                                        </>
                                    ) : null}
                                    {actions}
                                    {playground ? (
                                        <Button
                                            variant={testing ? "secondary" : "outline"}
                                            size="sm"
                                            aria-pressed={testing}
                                            onClick={() => setTesting((on) => !on)}
                                        >
                                            {testing ? (
                                                <ArrowsInSimple aria-hidden size={14} />
                                            ) : (
                                                <ArrowsOutSimple aria-hidden size={14} />
                                            )}
                                            {testLabel}
                                        </Button>
                                    ) : null}
                                </div>
                            </SheetHeader>
                            <EditableRevisionDrawerBody
                                revisionId={shownId}
                                kind={kind}
                                testing={testing}
                                canCommit={canCommit}
                                canDeploy={canDeploy}
                                configActions={configActions}
                                renderRuns={renderRuns}
                                onRefinePrompt={onRefinePrompt}
                                playground={playground}
                                onCommitted={(newRevisionId) =>
                                    onCommitted?.(shownId, newRevisionId)
                                }
                            />
                        </>
                    ) : null}
                </SheetContent>
            </Sheet>
            {/* Asks before a close or a switch drops unsaved edits. */}
            <AlertDialog
                open={pending !== null}
                onOpenChange={(next) => (next ? undefined : setPending(null))}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t("playground.panels.discardTitle")}</AlertDialogTitle>
                        <AlertDialogDescription>
                            {t("playground.panels.discardBody")}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel asChild>
                            <Button variant="outline">{t("playground.panels.keepEditing")}</Button>
                        </AlertDialogCancel>
                        <AlertDialogAction asChild>
                            <Button
                                variant="destructive"
                                onClick={() => {
                                    const next = pending
                                    setPending(null)
                                    if (next) act(next)
                                }}
                            >
                                {t("playground.panels.discard")}
                            </Button>
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    )
}
