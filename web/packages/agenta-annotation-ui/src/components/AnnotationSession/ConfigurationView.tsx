/**
 * ConfigurationView
 *
 * Read-only view of queue configuration — uses the same collapsible section
 * pattern as the evaluation run details ConfigurationView.
 *
 * Sections: General, Evaluators, Collaborator settings.
 */

import {memo, useCallback, useEffect, useMemo, useState} from "react"
import type {KeyboardEvent, PropsWithChildren} from "react"

import {annotationSessionController} from "@agenta/annotation"
import {
    deriveEvaluatorTypeLabel,
    extractEvaluatorParameters,
    parseOutputMetrics,
} from "@agenta/annotation"
import {Editor} from "@agenta/editor/editor"
import {SharedEditor} from "@agenta/editor/shared-editor"
import {simpleQueueMolecule} from "@agenta/entities/simpleQueue"
import {
    resolveOutputSchema,
    workflowLatestRevisionQueryAtomFamily,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {EntityDeleteModal} from "@agenta/entity-ui"
import {ArrowSquareOut, CaretDown} from "@phosphor-icons/react"
import {Button, Form, Input, Segmented, Skeleton, Tag, Typography} from "antd"
import {useAtomValue, useSetAtom} from "jotai"

import {useAnnotationNavigation} from "../../context/AnnotationUIContext"
import AssignmentsCell from "../AnnotationQueuesView/cells/AssignmentsCell"

const {Text} = Typography

// ============================================================================
// SECTION PRIMITIVES (matching eval run config pattern)
// ============================================================================

function SectionCard({children, className}: PropsWithChildren<{className?: string}>) {
    return <div className={`flex flex-col gap-4 p-4 ${className ?? ""}`}>{children}</div>
}

function CollapsibleSection({
    title,
    defaultCollapsed = false,
    children,
}: PropsWithChildren<{title: string; defaultCollapsed?: boolean}>) {
    const [collapsed, setCollapsed] = useState(defaultCollapsed)

    const toggle = useCallback(() => setCollapsed((v) => !v), [])
    const handleKeyDown = useCallback(
        (e: KeyboardEvent<HTMLDivElement>) => {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                toggle()
            }
        },
        [toggle],
    )

    return (
        <div className="flex flex-col bg-background rounded-lg border border-solid border-border-muted overflow-hidden">
            <div
                className="flex items-center justify-between px-4 h-11 cursor-pointer bg-muted"
                style={{borderBottom: collapsed ? undefined : "1px solid var(--border-muted)"}}
                role="button"
                tabIndex={0}
                onClick={toggle}
                onKeyDown={handleKeyDown}
            >
                <Text className="text-label font-semibold text-muted-foreground">{title}</Text>
                <Button
                    type="text"
                    size="small"
                    icon={
                        <CaretDown
                            size={12}
                            style={{
                                transform: collapsed ? "rotate(-90deg)" : undefined,
                                transition: "transform 0.2s",
                            }}
                        />
                    }
                    onClick={(e) => {
                        e.stopPropagation()
                        toggle()
                    }}
                />
            </div>
            {!collapsed && <div>{children}</div>}
        </div>
    )
}

function EmptyValue() {
    return <Text type="secondary">—</Text>
}

// ============================================================================
// EVALUATOR HELPERS
// ============================================================================

// ============================================================================
// READ-ONLY BOX (matches eval run details ReadOnlyBox pattern)
// ============================================================================

function ReadOnlyBox({children, className}: PropsWithChildren<{className?: string}>) {
    return (
        <div
            className={`rounded border border-solid border-border-muted bg-muted px-2.5 py-1.5 ${className ?? ""}`}
        >
            {children}
        </div>
    )
}

// ============================================================================
// EVALUATOR CARD
// ============================================================================

/** Derive the project base URL from the current pathname (e.g. /w/.../p/...) */
function getProjectBaseUrl(): string | null {
    if (typeof window === "undefined") return null
    const match = /^(\/w\/[^/]+\/p\/[^/]+)/.exec(window.location.pathname)
    return match?.[1] ?? null
}

const EvaluatorCard = memo(function EvaluatorCard({evaluatorId}: {evaluatorId: string}) {
    const [collapsed, setCollapsed] = useState(false)
    const [view, setView] = useState<"details" | "json">("details")

    const query = useAtomValue(workflowMolecule.selectors.query(evaluatorId))
    const evaluator = useAtomValue(workflowMolecule.selectors.data(evaluatorId))
    // Entity display name lives on the artifact; the revision's own `name`
    // carries the variant name ("default").
    const artifactName = useAtomValue(workflowMolecule.selectors.artifactName(evaluatorId))

    const displayName = artifactName || evaluator?.slug || evaluatorId.slice(0, 8)
    const isHuman = evaluator?.flags?.is_feedback ?? false
    const isCustom = evaluator?.flags?.is_custom ?? false
    const version = evaluator?.version
    const description = evaluator?.description
    const uri = evaluator?.data?.uri
    const typeLabel = deriveEvaluatorTypeLabel(uri)

    // The evaluator playground needs a revision id; `evaluatorId` is the evaluator's own id, so
    // the link opens its latest revision (as `EvaluatorDetailsPopover` does). No link until then.
    const latestRevisionId =
        useAtomValue(workflowLatestRevisionQueryAtomFamily(evaluatorId)).data?.id ?? null
    const evaluatorHref = useMemo(() => {
        const base = getProjectBaseUrl()
        return base && latestRevisionId
            ? `${base}/evaluators/playground?revisions=${latestRevisionId}`
            : undefined
    }, [latestRevisionId])

    const paramEntries = useMemo(
        () => extractEvaluatorParameters(evaluator?.data as Record<string, unknown> | null),
        [evaluator?.data],
    )

    const resolvedOutputSchema = useMemo(
        () => resolveOutputSchema(evaluator?.data as Record<string, unknown> | null),
        [evaluator?.data],
    )

    const outputMetrics = useMemo(
        () => parseOutputMetrics(resolvedOutputSchema),
        [resolvedOutputSchema],
    )

    // Serialize evaluator to JSON for the JSON view
    const evaluatorJson = useMemo(() => {
        if (!evaluator) return ""
        const seen = new WeakSet()
        try {
            return JSON.stringify(
                evaluator,
                (_key, value) => {
                    if (typeof value === "object" && value !== null) {
                        if (seen.has(value)) return "[Circular]"
                        seen.add(value)
                    }
                    if (typeof value === "function") return undefined
                    return value
                },
                2,
            )
        } catch {
            return ""
        }
    }, [evaluator])

    const hasEvaluatorJson = evaluatorJson.trim().length > 0

    const evaluatorJsonKey = useMemo(() => {
        const prefix = evaluator?.id ?? evaluatorId
        if (!hasEvaluatorJson) return `${prefix}-empty`
        const sample = evaluatorJson.slice(0, 32)
        return `${prefix}-${sample.length}-${sample}`
    }, [evaluator?.id, evaluatorId, evaluatorJson, hasEvaluatorJson])

    if (query.isPending) {
        return (
            <SectionCard>
                <Skeleton active paragraph={{rows: 2}} title={false} />
            </SectionCard>
        )
    }

    return (
        <SectionCard className="!gap-0 !p-0 overflow-hidden">
            {/* Evaluator header */}
            <div
                className="flex h-10 items-center justify-between gap-2 bg-muted px-3"
                style={{
                    borderBottom: "1px solid var(--border-muted)",
                }}
            >
                <div className="flex min-w-0 items-center gap-2">
                    {evaluatorHref ? (
                        <Tag
                            className="!m-0 !bg-secondary !border-border !text-foreground cursor-pointer"
                            icon={<ArrowSquareOut size={12} className="mr-1" />}
                            onClick={() => window.open(evaluatorHref, "_blank")}
                        >
                            {displayName}
                        </Tag>
                    ) : (
                        <Tag className="!m-0 !bg-secondary !border-border !text-foreground">
                            {displayName}
                        </Tag>
                    )}
                    {version ? (
                        <span className="rounded-md bg-secondary px-2 py-0.5 text-label text-muted-foreground">
                            V{version}
                        </span>
                    ) : null}
                    {isHuman && (
                        <Tag color="purple" className="!m-0">
                            Human
                        </Tag>
                    )}
                </div>
                <div className="flex items-center gap-2">
                    {hasEvaluatorJson && (
                        <Segmented
                            options={[
                                {label: "Details", value: "details"},
                                {label: "JSON", value: "json"},
                            ]}
                            size="small"
                            value={view}
                            onChange={(val) => setView(val as "details" | "json")}
                        />
                    )}
                    <Button
                        type="text"
                        size="small"
                        icon={
                            <CaretDown
                                size={12}
                                style={{
                                    transform: collapsed ? "rotate(-90deg)" : undefined,
                                    transition: "transform 0.2s",
                                }}
                            />
                        }
                        onClick={() => setCollapsed((v) => !v)}
                    />
                </div>
            </div>

            {!collapsed && (
                <div className="flex flex-col gap-4 p-3">
                    {view === "json" && hasEvaluatorJson ? (
                        <div className="rounded-md border border-solid border-border-muted bg-muted">
                            <Editor
                                key={evaluatorJsonKey}
                                initialValue={evaluatorJson}
                                language="json"
                                codeOnly
                                showToolbar={false}
                                disabled
                                enableResize={false}
                                boundWidth
                                dimensions={{width: "100%", height: 260}}
                            />
                        </div>
                    ) : (
                        <Form layout="vertical" requiredMark={false}>
                            {/* Evaluator type */}
                            {typeLabel && (
                                <Form.Item label="Evaluator type" style={{marginBottom: 12}}>
                                    <Tag
                                        color={isHuman ? "purple" : isCustom ? "blue" : "default"}
                                        className="!m-0"
                                    >
                                        {typeLabel}
                                    </Tag>
                                </Form.Item>
                            )}

                            {/* Description */}
                            {description && (
                                <Form.Item label="Description" style={{marginBottom: 12}}>
                                    <Text type="secondary">{description}</Text>
                                </Form.Item>
                            )}

                            {/* Parameters */}
                            {paramEntries.map((param) => (
                                <Form.Item
                                    key={param.key}
                                    label={param.label}
                                    style={{marginBottom: 12}}
                                >
                                    <ReadOnlyBox>
                                        {param.isMultiline ? (
                                            <pre className="m-0 max-h-48 overflow-auto whitespace-pre-wrap break-words text-label font-normal text-foreground">
                                                {param.displayValue}
                                            </pre>
                                        ) : (
                                            <span className="text-foreground break-words">
                                                {param.displayValue}
                                            </span>
                                        )}
                                    </ReadOnlyBox>
                                </Form.Item>
                            ))}

                            {/* Output metrics */}
                            {outputMetrics.map((metric, index) => (
                                <Form.Item
                                    key={metric.name}
                                    label={index === 0 ? "Output metrics" : ""}
                                    colon={index === 0}
                                    style={{marginBottom: 12}}
                                >
                                    <ReadOnlyBox>
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="font-semibold text-muted-foreground">
                                                {metric.name}
                                            </span>
                                            <Tag className="!m-0" bordered={false}>
                                                {metric.type}
                                            </Tag>
                                            {metric.required ? (
                                                <Tag
                                                    className="!m-0"
                                                    bordered={false}
                                                    color="success"
                                                >
                                                    Required
                                                </Tag>
                                            ) : (
                                                <Tag
                                                    className="!m-0"
                                                    bordered={false}
                                                    style={{
                                                        backgroundColor: "var(--secondary)",
                                                        color: "var(--muted-foreground)",
                                                    }}
                                                >
                                                    Optional
                                                </Tag>
                                            )}
                                        </div>
                                        {metric.description && (
                                            <div className="mt-1 text-muted-foreground">
                                                {metric.description}
                                            </div>
                                        )}
                                    </ReadOnlyBox>
                                </Form.Item>
                            ))}
                        </Form>
                    )}
                </div>
            )}
        </SectionCard>
    )
})

// ============================================================================
// EVALUATORS SECTION
// ============================================================================

const EvaluatorsSection = memo(function EvaluatorsSection() {
    const evaluatorIds = useAtomValue(annotationSessionController.selectors.evaluatorIds())

    if (evaluatorIds.length === 0) {
        return (
            <SectionCard>
                <Text type="secondary">No evaluators configured for this queue.</Text>
            </SectionCard>
        )
    }

    return (
        <div className="flex flex-col divide-y divide-border-muted">
            {evaluatorIds.map((id) => (
                <EvaluatorCard key={id} evaluatorId={id} />
            ))}
        </div>
    )
})

// ============================================================================
// COMPONENT
// ============================================================================

interface ConfigurationViewProps {
    queueId: string
}

const kindLabels: Record<string, string> = {
    traces: "Traces",
    testcases: "Test cases",
    testsets: "Test set",
    queries: "Queries",
}

const COMPACT_FORM_ITEM_CLASS = "!mb-0"

// ============================================================================
// GENERAL SECTION (editable name + description)
// ============================================================================

const GeneralSection = memo(function GeneralSection({queueId}: {queueId: string}) {
    const queue = useAtomValue(simpleQueueMolecule.selectors.data(queueId))
    const isDirty = useAtomValue(simpleQueueMolecule.selectors.isDirty(queueId))
    const updateQueue = useSetAtom(simpleQueueMolecule.actions.update)
    const discardQueue = useSetAtom(simpleQueueMolecule.actions.discard)

    const kind = queue?.data?.kind
    const serverName = queue?.name ?? ""
    const serverDescription = queue?.description ?? ""

    const [editName, setEditName] = useState(serverName)
    const [editDescription, setEditDescription] = useState(serverDescription)

    // Sync local state when server data changes (e.g. after save)
    useEffect(() => {
        if (!isDirty) {
            setEditName(serverName)
            setEditDescription(serverDescription)
        }
    }, [serverName, serverDescription, isDirty])

    const hasLocalChanges = useMemo(() => {
        return editName.trim() !== serverName.trim() || editDescription !== serverDescription
    }, [editName, editDescription, serverName, serverDescription])

    const handleSave = useCallback(() => {
        updateQueue(queueId, {
            name: editName.trim(),
            description: editDescription,
        })
    }, [updateQueue, queueId, editName, editDescription])

    const handleReset = useCallback(() => {
        setEditName(serverName)
        setEditDescription(serverDescription)
        discardQueue(queueId)
    }, [discardQueue, queueId, serverName, serverDescription])

    const handleDescriptionChange = useCallback((value: string) => {
        setEditDescription(value)
    }, [])

    return (
        <SectionCard>
            <Form layout="vertical" requiredMark={false}>
                <Form.Item className={COMPACT_FORM_ITEM_CLASS} label="Name">
                    <Input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        maxLength={100}
                        placeholder="Enter name"
                    />
                </Form.Item>

                <Form.Item
                    className={COMPACT_FORM_ITEM_CLASS}
                    label="Description"
                    style={{marginTop: 12}}
                >
                    <SharedEditor
                        initialValue={serverDescription}
                        value={editDescription}
                        placeholder="Enter description"
                        editorType="border"
                        handleChange={handleDescriptionChange}
                        editorProps={{
                            showToolbar: false,
                            showMarkdownToggleButton: false,
                            enableTokens: false,
                        }}
                    />
                </Form.Item>

                {hasLocalChanges && (
                    <div className="flex justify-end gap-2 pt-3">
                        <Button onClick={handleReset}>Reset</Button>
                        <Button type="primary" onClick={handleSave} disabled={!editName.trim()}>
                            Save
                        </Button>
                    </div>
                )}

                <Form.Item className={COMPACT_FORM_ITEM_CLASS} label="Type" style={{marginTop: 12}}>
                    {kind ? (
                        <Tag color={kind === "traces" ? "blue" : "green"}>
                            {kindLabels[kind] ?? kind}
                        </Tag>
                    ) : (
                        <EmptyValue />
                    )}
                </Form.Item>
            </Form>
        </SectionCard>
    )
})

const DeleteSection = memo(function DeleteSection({
    queueId,
    queueName,
}: {
    queueId: string
    queueName?: string | null
}) {
    const navigation = useAnnotationNavigation()
    const [deleteModalOpen, setDeleteModalOpen] = useState(false)

    const handleDeleteClick = useCallback(() => {
        setDeleteModalOpen(true)
    }, [])

    const handleDeleteClose = useCallback(() => {
        setDeleteModalOpen(false)
    }, [])

    const handleDeleteSuccess = useCallback(() => {
        setDeleteModalOpen(false)
        navigation.navigateToQueueList?.()
    }, [navigation])

    return (
        <>
            <div className="flex flex-col gap-4 p-4 rounded-lg border border-solid border-destructive/30 bg-destructive/10 dark:border-destructive/30 dark:bg-destructive/10">
                <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                    <div className="flex flex-col gap-1">
                        <Text className="text-label font-semibold text-destructive">
                            Delete queue
                        </Text>
                        <Text type="secondary">
                            Permanently remove this annotation queue and return to the queue list.
                        </Text>
                    </div>

                    <Button danger onClick={handleDeleteClick}>
                        Delete queue
                    </Button>
                </div>
            </div>

            <EntityDeleteModal
                open={deleteModalOpen}
                onClose={handleDeleteClose}
                onSuccess={handleDeleteSuccess}
                entities={[{type: "simpleQueue", id: queueId, name: queueName ?? undefined}]}
            />
        </>
    )
})

// ============================================================================
// MAIN COMPONENT
// ============================================================================

const ConfigurationView = memo(function ConfigurationView({queueId}: ConfigurationViewProps) {
    const queue = useAtomValue(simpleQueueMolecule.selectors.data(queueId))

    const assignments = queue?.data?.assignments
    const repeats = queue?.data?.repeats ?? 1

    if (!queue) {
        return (
            <div className="flex items-center justify-center flex-1 py-20">
                <Text type="secondary">Queue not found</Text>
            </div>
        )
    }

    return (
        <div className="flex flex-col flex-1 overflow-y-auto bg-muted py-6">
            <div className="w-full max-w-[560px] mx-auto flex flex-col gap-4 px-4">
                {/* ── General ── */}
                <CollapsibleSection title="General">
                    <GeneralSection queueId={queueId} />
                </CollapsibleSection>

                {/* ── Evaluators ── */}
                <CollapsibleSection title="Evaluators">
                    <EvaluatorsSection />
                </CollapsibleSection>

                {/* ── Collaborator settings ── */}
                <CollapsibleSection title="Collaborator settings">
                    <SectionCard>
                        <Form layout="vertical" requiredMark={false}>
                            <Form.Item label="Number of reviews per run" style={{marginBottom: 12}}>
                                <Text>{repeats}</Text>
                            </Form.Item>

                            <Form.Item label="Assignees" style={{marginBottom: 0}}>
                                {assignments && assignments.length > 0 ? (
                                    <AssignmentsCell assignments={assignments} />
                                ) : (
                                    <EmptyValue />
                                )}
                            </Form.Item>
                        </Form>
                    </SectionCard>
                </CollapsibleSection>

                {/* ── Delete ── */}
                <DeleteSection queueId={queueId} queueName={queue.name} />
            </div>
        </div>
    )
})

export default ConfigurationView
