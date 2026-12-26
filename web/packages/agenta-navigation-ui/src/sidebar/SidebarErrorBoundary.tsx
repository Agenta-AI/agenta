import {Component, type ReactNode} from "react"

/** A sidebar that throws shows `fallback`; the page beside it keeps working. */
export class SidebarErrorBoundary extends Component<
    {fallback: ReactNode; children: ReactNode},
    {failed: boolean}
> {
    state = {failed: false}

    static getDerivedStateFromError() {
        return {failed: true}
    }

    render() {
        return this.state.failed ? this.props.fallback : this.props.children
    }
}
