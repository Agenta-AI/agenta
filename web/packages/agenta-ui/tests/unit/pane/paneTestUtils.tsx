import type {ReactNode} from "react"

import {render, screen, waitFor, within} from "@testing-library/react"
import {expect} from "vitest"

import {PaneShell, type PaneLayout} from "../../../src/shell/pane"

export const renderInPane = (children: ReactNode, layout: PaneLayout = {kind: "page"}) =>
    render(<PaneShell layout={layout}>{children}</PaneShell>)

const path = () => screen.getByRole("navigation", {hidden: true})

/** The crumb of a level above the current one. */
export const crumb = (name: string) =>
    within(path()).getByRole("button", {name, hidden: true}) as HTMLButtonElement

/** Waits until the view with this title is the current one. */
export const here = (name: string) =>
    waitFor(() => expect(path().querySelector('[aria-current="page"]')?.textContent).toBe(name))

export const openView = () => document.querySelector<HTMLElement>("[data-view-top]")
