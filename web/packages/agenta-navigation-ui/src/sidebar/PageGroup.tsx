import {closedPageGroupsAtom, type SidebarPage} from "@agenta/navigation/sidebar"
import {CollapseCaret} from "@agenta/ui/ui"
import {useAtom} from "jotai"

import {GLIDE_ROW} from "./GlideArea"
import {PageRow} from "./PageRow"
import {RowLink} from "./RowLink"

/** Pages under one name. Their names stay in line with the other pages' names. */
export const PageGroup = ({page, selectedKey}: {page: SidebarPage; selectedKey?: string}) => {
    const [closed, setClosed] = useAtom(closedPageGroupsAtom)
    const open = !closed.includes(page.key)
    const toggle = () =>
        setClosed(open ? [...closed, page.key] : closed.filter((key) => key !== page.key))
    const pages = page.children ?? []
    return (
        <div className="ag-sb-list">
            <div {...GLIDE_ROW} className="ag-sb-row">
                <RowLink onClick={toggle} expanded={open}>
                    {page.icon}
                    <span className="truncate">{page.title}</span>
                    <CollapseCaret open={open} className="text-inherit" />
                </RowLink>
            </div>
            {pages
                .filter((child) => open || child.key === selectedKey)
                .map((child) => (
                    <PageRow
                        key={child.key}
                        page={child}
                        current={child.key === selectedKey}
                        nested
                    />
                ))}
        </div>
    )
}
