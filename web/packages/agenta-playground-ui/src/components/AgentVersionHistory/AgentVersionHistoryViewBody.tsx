import {useContext, useEffect, useMemo, useRef, useState} from "react"

import {
    workflowMolecule,
    workflowRevisionsByWorkflowListDataAtomFamily,
    workflowRevisionsByWorkflowQueryAtomFamily,
} from "@agenta/entities/workflow"
import {classifyAgentChanges, stableStringify} from "@agenta/entities/workflow/commitDiff"
import {ChangeSummary, commitDiffTextNow} from "@agenta/entity-ui/changes"
import {AgentEditorContext, useDrillInUI} from "@agenta/entity-ui/drill-in"
import {formatShortAge, textVersionAtom, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import versionCatalog from "@agenta/i18n/catalogs/playground.versionHistory"
import {buildVersionRows, revertAgentRevisionAtom} from "@agenta/playground/state"
import {firstReadFailed} from "@agenta/shared/utils"
import {
    EmptyBlock,
    ListGroup,
    ListRow,
    ListRowSkeleton,
    LoadingButton,
    RowBadgeView,
} from "@agenta/ui/composed"
import {
    PaneBody,
    PaneConfirmDialog,
    PaneFooter,
    PaneLoadView,
    useIsPanePhone,
    usePaneToast,
    type PaneLoad,
} from "@agenta/ui/pane"
import {Button, SkeletonBlock} from "@agenta/ui/ui"
import {useViewStep, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {ClockCounterClockwiseIcon} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import type {AgentVersionHistoryParams} from "./agentVersionHistoryView"
import {VersionRowsSkeleton} from "./VersionHistorySkeleton"

const REVERT_TOAST = "agent-version-revert"

/** The versions, newest first; a pick opens what that version changed against the one before it. */
const AgentVersionHistoryViewBody = ({params, nav}: ViewProps<AgentVersionHistoryParams>) => {
    const t = useT(versionCatalog, commonCatalog)
    const phone = useIsPanePhone()
    const {workflowId} = params
    const toast = usePaneToast(workflowId)

    // Reading the query atom is what fetches; the list atom resolves the refs it primes.
    const query = useAtomValue(workflowRevisionsByWorkflowQueryAtomFamily(workflowId))
    const revisions = useAtomValue(workflowRevisionsByWorkflowListDataAtomFamily(workflowId))
    const rows = useMemo(() => buildVersionRows(revisions), [revisions])
    // The list is cached: a version saved since the last open is missing until it is read again.
    const refetch = useRef(query.refetch)
    refetch.current = query.refetch
    const [fresh, setFresh] = useState(false)
    useEffect(() => {
        let live = true
        void refetch.current().finally(() => {
            if (live) setFresh(true)
        })
        return () => {
            live = false
        }
    }, [workflowId])

    const [picked, setPicked] = useState(params.versionId ?? null)
    const [showsChanges, setShowsChanges] = useState(Boolean(params.versionId))
    const latest = rows[0]
    const selectedId = picked ?? (fresh ? (latest?.id ?? null) : null)
    const index = rows.findIndex((row) => row.id === selectedId)
    const selected = rows[index]
    const previous = rows[index + 1]

    useViewTitle(t("playground.versionHistory.title"))
    // Off a phone the path stays on the view, and Cancel goes back to the list.
    useViewStep(
        phone && showsChanges && selected
            ? {
                  title: t("playground.versionHistory.version", {version: selected.version}),
                  onBack: () => setShowsChanges(false),
              }
            : null,
    )

    const selectedParams = useAtomValue(
        workflowMolecule.selectors.serverConfiguration(selected?.id ?? ""),
    )
    const previousParams = useAtomValue(
        workflowMolecule.selectors.serverConfiguration(previous?.id ?? ""),
    )
    const selectedSchemas = useAtomValue(workflowMolecule.selectors.serverData(selected?.id ?? ""))
        ?.data?.schemas
    const latestParams = useAtomValue(workflowMolecule.selectors.configuration(latest?.id ?? ""))
    const latestSchemas = useAtomValue(workflowMolecule.selectors.data(latest?.id ?? ""))?.data
        ?.schemas
    // The change's words are built in the active language.
    const textVersion = useAtomValue(textVersionAtom)
    const sections = useMemo(
        () =>
            selectedParams && previousParams
                ? classifyAgentChanges(selectedParams, previousParams, commitDiffTextNow())
                : [],
        [selectedParams, previousParams, textVersion],
    )
    const matchesLatest = useMemo(
        () =>
            stableStringify(selectedParams) === stableStringify(latestParams) &&
            stableStringify(selectedSchemas ?? {}) === stableStringify(latestSchemas ?? {}),
        [selectedParams, latestParams, selectedSchemas, latestSchemas],
    )

    // The version the pane shows, when the pane is this agent's: a revert is saved on top of it.
    const editor = useContext(AgentEditorContext)
    const shownId = editor?.currentRevisionId?.() ?? editor?.revisionId
    const shown = rows.find((row) => row.id === shownId)
    const {onWorkflowRevisionCommitted: showVersion} = useDrillInUI()
    const isNewer = Boolean(shown && selected && showVersion && selected.version > shown.version)

    const revert = useSetAtom(revertAgentRevisionAtom)
    const [asking, setAsking] = useState(false)
    const [reverting, setReverting] = useState(false)
    const runRevert = async (target: {id: string; version: number}, revisionId: string) => {
        setReverting(true)
        const landed = await revert({revisionId, targetRevisionId: target.id}).catch(() => false)
        setReverting(false)
        toast.show(
            landed
                ? {
                      id: REVERT_TOAST,
                      kind: "success",
                      text: t("playground.versionHistory.reverted", {version: target.version}),
                  }
                : {
                      id: REVERT_TOAST,
                      kind: "error",
                      text: t("playground.versionHistory.revertFailed"),
                      action: {
                          label: t("common.retry"),
                          onSelect: () => void runRevert(target, revisionId),
                      },
                      pinned: true,
                  },
        )
    }

    const load: PaneLoad<typeof rows> = rows.length
        ? {kind: "ready", value: rows}
        : query.isError || firstReadFailed(query)
          ? {
                kind: "error",
                title: t("playground.versionHistory.couldNotLoadVersions"),
                onRetry: () => void query.refetch(),
                retrying: query.isFetching,
            }
          : query.isPending || !fresh
            ? {kind: "loading"}
            : {kind: "ready", value: rows}
    const changesOpen = showsChanges && Boolean(selected)
    // With no version there is nothing to revert to.
    const hasFooter = phone ? changesOpen : load.kind === "loading" || rows.length > 0
    const changesLoading = !selectedParams || Boolean(previous && !previousParams)

    const list = (
        <PaneLoadView
            load={load}
            label={t("playground.versionHistory.loading")}
            skeleton={<VersionRowsSkeleton />}
        >
            {(versions) =>
                versions.length ? (
                    <ListGroup aria-label={t("playground.versionHistory.title")} lines={2}>
                        {versions.map((row, position) => (
                            <ListRow
                                key={row.id}
                                title={t("playground.versionHistory.version", {
                                    version: row.version,
                                })}
                                titleChip={
                                    row.isLatest ? (
                                        <RowBadgeView
                                            badge={{
                                                kind: "status",
                                                tone: "default",
                                                label: t("playground.versionHistory.latest"),
                                            }}
                                        />
                                    ) : undefined
                                }
                                meta={row.message ?? undefined}
                                end={
                                    row.createdAt
                                        ? {
                                              kind: "value",
                                              text: formatShortAge(Date.parse(row.createdAt)),
                                          }
                                        : undefined
                                }
                                selected={!phone && row.id === selected?.id}
                                disabledReason={
                                    reverting ? t("playground.versionHistory.reverting") : undefined
                                }
                                onPick={() => {
                                    setPicked(row.id)
                                    // The first version has no diff, but a phone needs its Revert.
                                    if (phone || position < versions.length - 1)
                                        setShowsChanges(true)
                                }}
                            />
                        ))}
                    </ListGroup>
                ) : (
                    <EmptyBlock
                        icon={<ClockCounterClockwiseIcon />}
                        title={t("playground.versionHistory.noVersions")}
                        description={t("playground.versionHistory.noVersionsBody")}
                    />
                )
            }
        </PaneLoadView>
    )

    const primary =
        isNewer && selected ? (
            <Button
                onClick={() => {
                    showVersion?.(selected.id)
                    nav.cancel()
                }}
            >
                {t("playground.versionHistory.updateToVersion", {version: selected.version})}
            </Button>
        ) : (
            <LoadingButton
                loading={reverting}
                aria-label={reverting ? t("playground.versionHistory.reverting") : undefined}
                disabled={!selected || changesLoading || matchesLatest}
                onClick={() => setAsking(true)}
            >
                {selected && !selected.isLatest
                    ? t("playground.versionHistory.revertToVersion", {version: selected.version})
                    : t("playground.versionHistory.revert")}
            </LoadingButton>
        )
    return (
        <>
            <PaneBody>
                {changesOpen && selected ? (
                    <>
                        {/* A phone names the version in its bar. */}
                        {phone ? null : (
                            <>
                                <h2 className="m-0 text-title font-semibold text-foreground">
                                    {t("playground.versionHistory.whatVersionChanged", {
                                        version: selected.version,
                                    })}
                                </h2>
                                {selected.message ? (
                                    <p className="m-0 text-body-sm text-muted-foreground">
                                        {selected.message}
                                    </p>
                                ) : null}
                            </>
                        )}
                        {changesLoading ? (
                            <ChangesSkeleton label={t("playground.versionHistory.loading")} />
                        ) : (
                            <ChangeSummary sections={sections} />
                        )}
                    </>
                ) : (
                    list
                )}
            </PaneBody>
            {hasFooter ? (
                <PaneFooter>
                    {phone ? null : (
                        <Button
                            variant="ghost"
                            disabled={reverting}
                            onClick={changesOpen ? () => setShowsChanges(false) : nav.cancel}
                        >
                            {t("common.cancel")}
                        </Button>
                    )}
                    {primary}
                </PaneFooter>
            ) : null}
            {selected && latest ? (
                <PaneConfirmDialog
                    open={asking}
                    onOpenChange={setAsking}
                    title={t("playground.versionHistory.revertTitle", {version: selected.version})}
                    description={t("playground.versionHistory.revertDescription", {
                        next: latest.version + 1,
                        version: selected.version,
                        latest: latest.version,
                    })}
                    confirmLabel={t("playground.versionHistory.revert")}
                    // The dialog closes at once: the footer's button is busy, and a toast tells.
                    onConfirm={() => void runRevert(selected, shown?.id ?? latest.id)}
                />
            ) : null}
        </>
    )
}

const ChangesSkeleton = ({label}: {label: string}) => (
    <div role="status" aria-busy aria-label={label} className="flex flex-col gap-4">
        {[0, 1].map((index) => (
            <div key={index} className="flex flex-col gap-1">
                <span className="flex h-5 items-center">
                    <SkeletonBlock className="h-3 w-20" />
                </span>
                <div className="rounded-lg border border-solid border-border">
                    <ListRowSkeleton index={index} end />
                </div>
            </div>
        ))}
    </div>
)

export default AgentVersionHistoryViewBody
