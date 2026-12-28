import {act, type ReactNode} from "react"

import {PaneRoot, PaneShell, type PaneMenuItem} from "@agenta/ui/pane"
import {fireEvent, render, screen, within} from "@testing-library/react"

import {
    useChannelPanel,
    type ChannelsPanelRenderProps,
    type UseChannelPanelOptions,
} from "../../src/channels/useChannelPanel"
import {ChannelViewChromeHost, type ChannelViewChrome} from "../../src/channels/viewChrome"

globalThis.IS_REACT_ACT_ENVIRONMENT = true
// The pane and its lists watch their size; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
}
// jsdom cannot scroll.
Element.prototype.scrollIntoView ??= () => undefined

type HeaderParts = Pick<ChannelViewChrome, "actions" | "menu">

/** The header actions and the ··· rows of a view, as plain buttons. */
const HeaderButtons = ({actions = [], menu = []}: HeaderParts) =>
    [...actions, ...(menu as PaneMenuItem[])].map((item) =>
        "onSelect" in item ? (
            <button key={item.key} type="button" onClick={() => item.onSelect?.()}>
                {item.label}
            </button>
        ) : null,
    )

/** Draws an open panel with its way back and its header parts. */
export const renderPanel = ({
    open,
    title,
    onBack,
    actions,
    menu,
    children,
}: ChannelsPanelRenderProps) =>
    open ? (
        <div data-testid="panel" data-title={title}>
            {onBack ? (
                <button type="button" onClick={onBack}>
                    Step back
                </button>
            ) : null}
            <HeaderButtons actions={actions} menu={menu} />
            {children}
        </div>
    ) : null

/** A bare entry point for the panel: one row per platform that opens it there. */
export const PanelHarness = (props: UseChannelPanelOptions) => {
    const panel = useChannelPanel(props)
    return (
        <>
            {(["slack", "telegram", "whatsapp"] as const).map((platform) => (
                <button
                    key={platform}
                    type="button"
                    data-testid={`channels-row-${platform}`}
                    onClick={() => panel.open(platform)}
                >
                    {platform}
                </button>
            ))}
            {panel.panel}
        </>
    )
}

/** Lets the promises that already resolved reach the screen. */
export const settle = () => act(async () => undefined)

const inPane = (node: ReactNode) => (
    <PaneShell>
        <PaneRoot>{node}</PaneRoot>
    </PaneShell>
)

/** Draws one view in a real pane, with its header parts as plain buttons. */
export const renderView = async (node: ReactNode) => {
    const frame = (view: ReactNode) =>
        inPane(
            <ChannelViewChromeHost
                render={({actions, menu}, _leave, children) => (
                    <>
                        <HeaderButtons actions={actions} menu={menu} />
                        {children}
                    </>
                )}
            >
                {view}
            </ChannelViewChromeHost>,
        )
    const result = render(frame(node))
    await settle()
    return result
}

/** Draws a page or a panel host in a real pane, for its toasts and dialogs. */
export const renderHost = async (node: ReactNode) => {
    const result = render(inPane(node))
    await settle()
    return result
}

export const click = (element: Element | null) => {
    if (!element) throw new Error("nothing to click")
    return act(async () => void fireEvent.click(element))
}

export const press = (name: string | RegExp, scope: HTMLElement = document.body) =>
    click(within(scope).getByRole("button", {name}))

/** Picks one option of a choice, such as "Your own bot". */
export const choose = (name: string | RegExp, scope: HTMLElement = document.body) =>
    click(within(scope).getByRole("radio", {name}))

export const fill = (element: Element, value: string) =>
    act(async () => void fireEvent.change(element, {target: {value}}))

/** The input of one declared setup field. */
export const setupField = (name: string) => {
    const field = screen.getByTestId(`channels-field-${name}`).querySelector("input, textarea")
    if (!field) throw new Error(`no input in ${name}`)
    return field as HTMLInputElement
}

/** The text of every row in the list with this label. */
export const rowsOf = (label: string) =>
    [...screen.getByRole("region", {name: label}).querySelectorAll("[data-group-row]")].map(
        (row) => row.textContent,
    )
