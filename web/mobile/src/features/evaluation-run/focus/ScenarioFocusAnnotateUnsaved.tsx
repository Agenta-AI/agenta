import {useT} from "@agenta/i18n"
import annotateCatalog from "@agenta/i18n/catalogs/evaluations.scenarioFocusAnnotate"
import obsAnnotateCatalog from "@agenta/i18n/catalogs/observability.annotate"
import {LoadingButton} from "@agenta/ui/composed"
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
} from "@agenta/ui/ui"

/**
 * The warning before the panel, the drawer or the test case changes while the panel has unsaved
 * work: annotation values, review drafts or test case changes. Nothing moves until the user
 * picks: Save saves it all and then moves, Discard drops it and moves, Keep editing stays.
 */
export const ScenarioFocusAnnotateUnsaved = ({
    open,
    saving,
    onSave,
    onDiscard,
    onKeep,
}: {
    open: boolean
    saving: boolean
    onSave: () => void
    onDiscard: () => void
    onKeep: () => void
}) => {
    const t = useT(annotateCatalog, obsAnnotateCatalog)
    return (
        <AlertDialog open={open} onOpenChange={(next) => !next && !saving && onKeep()}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>
                        {t("evaluations.scenarioFocusAnnotate.unsavedTitle")}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        {t("evaluations.scenarioFocusAnnotate.unsavedBody")}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogAction asChild>
                        <Button
                            variant="ghost"
                            className="text-destructive"
                            disabled={saving}
                            onClick={onDiscard}
                        >
                            {t("evaluations.scenarioFocusAnnotate.discardChanges")}
                        </Button>
                    </AlertDialogAction>
                    <AlertDialogCancel asChild>
                        <Button variant="outline" disabled={saving} onClick={onKeep}>
                            {t("evaluations.scenarioFocusAnnotate.keepEditing")}
                        </Button>
                    </AlertDialogCancel>
                    <LoadingButton loading={saving} onClick={onSave}>
                        {t("observability.annotate.save")}
                    </LoadingButton>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
