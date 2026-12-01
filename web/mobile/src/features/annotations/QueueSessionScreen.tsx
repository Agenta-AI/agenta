import {useCallback, useRef} from "react"

import {annotationSessionController, type SessionView} from "@agenta/annotation"
import {simpleQueueMolecule} from "@agenta/entities/simpleQueue"
import {useT} from "@agenta/i18n"
import queueScreensCatalog from "@agenta/i18n/catalogs/annotation.queueScreens"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Button, SkeletonBlock} from "@agenta/ui/ui"
import {ArrowLeft} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"
import dynamic from "next/dynamic"
import Link from "next/link"

import {PageTitle} from "@/components/PageTitle"
import {ScreenScaffold} from "@/components/ScreenScaffold"
import {useBindWorkspaceMembers} from "@/features/members/useBindWorkspaceMembers"

import {useBindProjectContext} from "../context/useBindProjectContext"
import {useProjectPermission} from "../context/useProjectPermission"
import {useDeveloperViewEnabled} from "../developer/developerViewAccess"
import {AppShell} from "../nav/AppShell"

import {QueueSessionBody} from "./QueueSessionBody"
import {QueueSessionTabs} from "./QueueSessionTabs"
import {useAddToTestsetToast} from "./useAddToTestsetToast"
import {useQueueSessionRoute} from "./useQueueSessionRoute"

// The modal pulls the commit flow and the testset picker; it loads the first time it opens.
const AddToTestsetModal = dynamic(
    () => import("./AddToTestsetModal").then((m) => m.AddToTestsetModal),
    {ssr: false},
)

/** One annotation queue: the header with its three views, and the view below it. */
export const QueueSessionScreen = ({
    workspaceId,
    projectId,
    queueId,
}: {
    workspaceId: string
    projectId: string
    queueId: string
}) => {
    const t = useT(queueScreensCatalog, commonCatalog)
    useBindProjectContext(projectId)
    // The panel's last author and the All annotations authors name people from the member list.
    useBindWorkspaceMembers()
    const base = `/w/${workspaceId}/p/${projectId}`
    const {view, setView} = useQueueSessionRoute(queueId)
    // The Annotate view sets this while it is open: a tab switch with unsaved values waits for its
    // dialog, as a move to another item does. The other views have nothing to lose.
    const leaveGuard = useRef<(go: () => void) => void>((go) => go())
    const changeView = useCallback(
        (next: SessionView) => leaveGuard.current(() => setView(next)),
        [setView],
    )
    const canEdit = useProjectPermission(projectId, "edit_evaluation_queues")
    const queueQuery = useAtomValue(simpleQueueMolecule.selectors.query(queueId))
    const queueName = useAtomValue(annotationSessionController.selectors.queueName())
    const modalOpen = useAtomValue(annotationSessionController.selectors.isAddToTestsetModalOpen())
    useAddToTestsetToast(base)
    // The queue page also opens on the evaluations view alone; the queue list then is not
    // there, so the run list takes its place, and Back goes to the queue's run. The run opens on
    // Overview: with no view, a human run still in review would open this queue again. A delete
    // goes to the list, since deleting a run's default queue deletes the run.
    const queueListOn = useDeveloperViewEnabled("annotation-queues") === true
    const listHref = queueListOn ? `${base}/annotations` : `${base}/evaluations`
    const runId = queueQuery.data?.run_id
    const backHref =
        !queueListOn && runId ? `${base}/evaluations/results/${runId}?view=overview` : listHref
    const backLabel = queueListOn ? t("annotation.queueScreens.backToQueues") : t("common.back")

    const title = queueName || "Untitled Queue"
    return (
        <>
            <PageTitle title={queueQuery.data ? title : t("annotation.queueScreens.listTitle")} />
            <AppShell workspaceId={workspaceId} projectId={projectId}>
                <ScreenScaffold
                    fill
                    header={
                        <div className="box-border flex shrink-0 flex-col gap-3 border-0 border-b border-solid border-border px-4 pb-2 pt-3 sm:flex-row sm:items-center">
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                                <Button size="icon-sm" variant="ghost" asChild>
                                    <Link href={backHref} prefetch={false} aria-label={backLabel}>
                                        <ArrowLeft aria-hidden size={16} />
                                    </Link>
                                </Button>
                                {queueQuery.isPending ? (
                                    <SkeletonBlock className="h-5 w-48" />
                                ) : queueQuery.data ? (
                                    <h1 className="m-0 min-w-0 truncate text-heading text-foreground">
                                        {title}
                                    </h1>
                                ) : null}
                            </div>
                            {queueQuery.data ? (
                                <QueueSessionTabs view={view} onChange={changeView} />
                            ) : null}
                        </div>
                    }
                >
                    <QueueSessionBody
                        queueId={queueId}
                        base={base}
                        listHref={listHref}
                        backLabel={backLabel}
                        view={view}
                        canEdit={canEdit}
                        onViewChange={changeView}
                        leaveGuard={leaveGuard}
                    />
                </ScreenScaffold>
            </AppShell>
            {modalOpen ? <AddToTestsetModal queueId={queueId} queueName={title} /> : null}
        </>
    )
}
