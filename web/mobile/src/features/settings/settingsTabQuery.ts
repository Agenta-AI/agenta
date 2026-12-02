import type {ParsedUrlQuery} from "querystring"

/** The query for another settings tab. An open service account belongs to its tab, so it is dropped. */
export const settingsTabQuery = (query: ParsedUrlQuery, tab: string): ParsedUrlQuery => {
    const {account: _account, ...rest} = query
    return {...rest, tab}
}
