import {useEffect, useState} from "react"

import type {ModelOption} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import providerConnectionCatalog from "@agenta/i18n/catalogs/entityUi.providerConnection"
import {ListRow} from "@agenta/ui/composed"
import {ScrollSentinel} from "@agenta/ui/layout"

/** How many rows mount at a time: an endpoint can serve thousands of models. */
const PAGE = 60

/** One checkbox row per model, for a `ListGroup`; more rows mount as the list scrolls. */
export const ModelRows = ({
    options,
    onToggle,
    lockedReason,
    resetKey = "",
    namesOnly = false,
}: {
    options: readonly ModelOption[]
    onToggle: (id: string, checked: boolean) => void
    /** The rows show what is active and cannot be changed. */
    lockedReason?: string
    /** A new search starts from the first page. */
    resetKey?: string
    /** No ID beside a name. */
    namesOnly?: boolean
}) => {
    const t = useT(providerConnectionCatalog)
    const [mounted, setMounted] = useState(PAGE)
    useEffect(() => setMounted(PAGE), [resetKey])
    return (
        <>
            {options.slice(0, mounted).map((option) => (
                <ListRow
                    key={option.id}
                    title={option.name ?? option.id}
                    titleChip={
                        !namesOnly && option.name && option.name !== option.id ? (
                            <span className="min-w-0 truncate font-mono text-code-sm text-muted-foreground">
                                {option.id}
                            </span>
                        ) : undefined
                    }
                    checkbox={{
                        checked: option.checked,
                        onChange: (next) => onToggle(option.id, next),
                    }}
                    disabledReason={lockedReason}
                    end={
                        option.unavailable
                            ? {
                                  kind: "badge",
                                  badge: {
                                      kind: "status",
                                      tone: "warning",
                                      label: t("entityUi.providerConnection.unavailable"),
                                  },
                              }
                            : option.isDefault
                              ? {
                                    kind: "value",
                                    text: t("entityUi.providerConnection.recommended"),
                                }
                              : undefined
                    }
                />
            ))}
            {options.length > mounted ? (
                <ScrollSentinel
                    onVisible={() => setMounted((count) => count + PAGE)}
                    hasMore
                    isFetching={false}
                />
            ) : null}
        </>
    )
}
