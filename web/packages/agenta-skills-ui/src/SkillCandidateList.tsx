import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {ListGroup, ListRow} from "@agenta/ui/composed"

export interface SkillCandidate {
    key: string
    title: string
    description?: string | null
    /** The skill ships files that run as programs. */
    runsPrograms?: boolean
}

export interface UnavailableSkill {
    key: string
    title: string
    reason: string
    /** Why, in the parser's words. */
    detail?: string
}

/** Pickable skills as checkbox rows, then the ones that cannot be added. */
export function SkillCandidateList({
    label,
    candidates,
    picked,
    onPick,
    unavailable = [],
    disabledReason,
}: {
    label: string
    candidates: SkillCandidate[]
    picked: ReadonlySet<string>
    onPick: (next: Set<string>) => void
    unavailable?: UnavailableSkill[]
    /** The picked skills are being added. */
    disabledReason?: string
}) {
    const t = useT(skillsEditorCatalog)
    const all = candidates.length > 0 && picked.size === candidates.length
    const toggle = (key: string, on: boolean) => {
        const next = new Set(picked)
        if (on) next.add(key)
        else next.delete(key)
        onPick(next)
    }
    return (
        <>
            {candidates.length ? (
                <ListGroup
                    lines="phone-2"
                    label={{
                        children: label,
                        action:
                            candidates.length > 1
                                ? {
                                      kind: "text",
                                      disabledReason,
                                      label: all
                                          ? t("skills.editor.clearAll")
                                          : t("skills.editor.selectAll"),
                                      onSelect: () =>
                                          onPick(new Set(all ? [] : candidates.map((c) => c.key))),
                                  }
                                : undefined,
                    }}
                >
                    {candidates.map((candidate) => (
                        <ListRow
                            key={candidate.key}
                            checkbox={{
                                checked: picked.has(candidate.key),
                                onChange: (on) => toggle(candidate.key, on),
                            }}
                            selected={picked.has(candidate.key)}
                            disabledReason={disabledReason}
                            title={candidate.title}
                            meta={candidate.description ?? undefined}
                            end={
                                candidate.runsPrograms
                                    ? {
                                          kind: "badge",
                                          badge: {
                                              kind: "status",
                                              tone: "warning",
                                              label: t("skills.editor.runsPrograms"),
                                          },
                                      }
                                    : undefined
                            }
                        />
                    ))}
                </ListGroup>
            ) : null}
            {unavailable.length ? (
                <ListGroup label={{children: t("skills.editor.notAvailable")}}>
                    {unavailable.map((item) => (
                        <ListRow
                            key={item.key}
                            title={item.title}
                            disabledReason={item.detail ?? item.reason}
                            end={{kind: "value", text: item.reason}}
                        />
                    ))}
                </ListGroup>
            ) : null}
        </>
    )
}
