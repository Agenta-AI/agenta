/** "Add subagents": the agents this agent can call. Presentational: every agent is a prop. */
import {useMemo, useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import addSubagentCatalog from "@agenta/i18n/catalogs/entityUi.addSubagent"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import type {AgentIconSelection} from "@agenta/ui/agent-icon"
import {Banner, EmptyBlock, GroupLabel, ListGroup, ListRow} from "@agenta/ui/composed"
import {PaneBody, useIsPanePhone, usePaneAnnounce, usePaneToast} from "@agenta/ui/pane"
import {MagnifyingGlass, Plus, Robot, Trash} from "@phosphor-icons/react"

import {SubagentMark} from "./SubagentMark"
import {SubagentGroupsSkeleton} from "./SubagentSkeletons"

const ADD_FAILED = "subagent-add"

/** One selectable agent. */
export interface SubagentOption {
    /** The agent's identity, and the key the caller adds and removes by. */
    id: string
    name: string
    description?: string
    icon: AgentIconSelection | null
    /** Already a subagent of the agent being edited. */
    added: boolean
}

export type SubagentLoad =
    | {kind: "loading"}
    | {kind: "ready"}
    /** These agents are not in the list; "all": the list itself did not load. */
    | {kind: "failed"; agents: number | "all"; retrying?: boolean; onRetry: () => void}

export interface AddSubagentListProps {
    /** Every agent in the project, minus the one being edited. */
    options: SubagentOption[]
    load: SubagentLoad
    /** Resolves to whether the agent now has it. */
    onAdd: (option: SubagentOption) => Promise<boolean>
    onRemove: (option: SubagentOption) => void
}

export function AddSubagentList({options, load, onAdd, onRemove}: AddSubagentListProps) {
    const t = useT(
        addSubagentCatalog,
        commonCatalog,
        configItemsCatalog,
        integrationViewsCatalog,
        uiControlsCatalog,
    )
    const phone = useIsPanePhone()
    const announce = usePaneAnnounce()
    const toast = usePaneToast()
    const [search, setSearch] = useState("")
    // One write at a time: two at once both start from the same list.
    const [adding, setAdding] = useState<SubagentOption | null>(null)

    const add = async (option: SubagentOption) => {
        toast.dismiss(ADD_FAILED)
        setAdding(option)
        const added = await onAdd(option).catch(() => false)
        setAdding(null)
        if (added) {
            announce(t("entityUi.addSubagent.addedName", {name: option.name}))
            return
        }
        toast.show({
            id: ADD_FAILED,
            kind: "error",
            text: t("entityUi.addSubagent.addFailed", {name: option.name}),
            action: {label: t("common.retry"), onSelect: () => void add(option)},
        })
    }

    const query = search.trim()
    const visible = useMemo(() => {
        const q = query.toLowerCase()
        if (!q) return options
        return options.filter((option) =>
            [option.name, option.description ?? ""].some((text) => text.toLowerCase().includes(q)),
        )
    }, [options, query])

    const addedRow = (option: SubagentOption) => {
        const onSelect = () => onRemove(option)
        const icon = <Trash />
        return (
            <ListRow
                key={option.id}
                mark={<SubagentMark icon={option.icon} />}
                title={option.name}
                meta={option.description?.trim() || undefined}
                {...(phone
                    ? {
                          menu: {
                              label: t("ui.controls.moreActions"),
                              items: [
                                  {
                                      key: "remove",
                                      label: t("entityUi.integrationViews.removeFromAgent"),
                                      icon,
                                      tone: "destructive",
                                      onSelect,
                                  },
                              ],
                          },
                      }
                    : {
                          actions: [
                              {
                                  key: "remove",
                                  label: t("entityUi.configItems.removeName", {name: option.name}),
                                  icon,
                                  onSelect,
                              },
                          ],
                      })}
            />
        )
    }

    const availableRow = (option: SubagentOption) => {
        const addThis = () => void add(option)
        const busyLabel = adding
            ? t("entityUi.addSubagent.addingName", {name: adding.name})
            : undefined
        const busy = adding?.id === option.id
        return (
            <ListRow
                key={option.id}
                mark={<SubagentMark icon={option.icon} />}
                title={option.name}
                meta={option.description?.trim() || undefined}
                onPick={addThis}
                end={busy && busyLabel ? {kind: "busy", label: busyLabel} : undefined}
                disabledReason={busy ? undefined : busyLabel}
                actions={
                    adding
                        ? undefined
                        : [
                              {
                                  key: "add",
                                  label: t("entityUi.addSubagent.addAsSubagent", {
                                      name: option.name,
                                  }),
                                  icon: <Plus />,
                                  always: phone,
                                  onSelect: addThis,
                              },
                          ]
                }
            />
        )
    }

    const loading = load.kind === "loading"
    const added = visible.filter((option) => option.added)
    const others = visible.filter((option) => !option.added)
    const noMatch = !loading && options.length > 0 && visible.length === 0
    const showAdded = !loading && added.length > 0
    const failure = load.kind === "failed" ? load : null

    const notice = failure ? (
        <div className="pb-2">
            <Banner
                tone="warning"
                actions={[
                    {
                        label: t("common.retry"),
                        busy: failure.retrying,
                        onSelect: failure.onRetry,
                    },
                ]}
            >
                {failure.agents === "all" || options.length === 0
                    ? t("entityUi.addSubagent.noneLoaded")
                    : t("entityUi.addSubagent.agentsNotLoaded", {count: failure.agents})}
            </Banner>
        </div>
    ) : null
    if (load.kind === "ready" && options.length === 0)
        return (
            <PaneBody>
                <EmptyBlock
                    icon={<Robot />}
                    title={t("entityUi.addSubagent.noAgentsYet")}
                    description={t("entityUi.addSubagent.createAgentFirst")}
                />
            </PaneBody>
        )
    return (
        <PaneBody>
            {/* Spaced by the labels, not by a gap, so a group that folds away leaves no space. */}
            <div className="flex min-w-0 flex-col">
                <div className="pb-1">
                    {/* Always in this place, so the field keeps its focus while the groups change. */}
                    <GroupLabel
                        text={loading ? "loading" : noMatch ? "hidden" : undefined}
                        search={{
                            value: search,
                            onChange: setSearch,
                            placeholder: t("entityUi.addSubagent.searchAgents"),
                        }}
                    >
                        {showAdded
                            ? t("entityUi.addSubagent.onThisAgent")
                            : t("entityUi.addSubagent.allAgents")}
                    </GroupLabel>
                </div>
                {loading ? (
                    <div role="status" aria-busy aria-label={t("common.loading")}>
                        <SubagentGroupsSkeleton />
                    </div>
                ) : (
                    <>
                        <div>
                            <ListGroup
                                aria-label={t("entityUi.addSubagent.onThisAgent")}
                                lines="phone-2"
                                foldKey={query}
                            >
                                {added.map(addedRow)}
                            </ListGroup>
                        </div>
                        {showAdded && (others.length > 0 || notice) ? (
                            <div className="pb-1 pt-4">
                                <GroupLabel>{t("entityUi.addSubagent.allAgents")}</GroupLabel>
                            </div>
                        ) : null}
                        {notice}
                        <div>
                            <ListGroup
                                aria-label={t("entityUi.addSubagent.allAgents")}
                                lines="phone-2"
                                foldKey={query}
                            >
                                {others.map(availableRow)}
                            </ListGroup>
                        </div>
                    </>
                )}
            </div>
            {noMatch ? (
                <EmptyBlock
                    icon={<MagnifyingGlass />}
                    title={t("entityUi.addSubagent.noAgentsMatch", {query})}
                    description={t("entityUi.addSubagent.tryDifferentName")}
                    action={{
                        label: t("entityUi.addSubagent.clearSearch"),
                        onSelect: () => setSearch(""),
                    }}
                />
            ) : null}
        </PaneBody>
    )
}
