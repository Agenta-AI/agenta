import {createContext, useContext} from "react"

/** Which file cards a chat shows; a host that turns one off keeps the plain link or picture. */
export interface ChatFileCards {
    /** The preview that opens over a file name. */
    hover: boolean
    /** A picture in an answer as a card with its name and Download. */
    image: boolean
}

export const ChatFileCardsContext = createContext<ChatFileCards>({hover: true, image: true})

export const useChatFileCards = (): ChatFileCards => useContext(ChatFileCardsContext)
