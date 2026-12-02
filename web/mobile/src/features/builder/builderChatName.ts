import {createContext} from "react"

/** The builder chat's name, for the divider of messages sent with no agent; null where unknown. */
export const BuilderChatNameContext = createContext<string | null>(null)
