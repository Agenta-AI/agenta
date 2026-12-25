import {useEffect} from "react"

import type {ProviderConnection, SecretKind} from "@agenta/entities/secret"
import {ProviderOwnersContext, subscriptionTokenView} from "@agenta/entity-ui/secretProvider"
import {useViewStack, ViewStackHost} from "@agenta/ui/view-stack"
import type {Meta, StoryObj} from "@storybook/nextjs"
import {userEvent, within} from "storybook/test"

import type {AgentaDataParameters} from "../../.storybook/decorators/withAgentaData"

// The Claude subscription connect flow: a pasted `claude setup-token` value, checked by the API.
// The token route is answered by a stubbed fetch, so every state is reachable without a backend.

type TokenAnswer = "pending" | "rejected" | "unverified"

const ANSWERS: Record<Exclude<TokenAnswer, "pending">, {status: number; detail: object}> = {
    rejected: {
        status: 422,
        detail: {
            code: "subscription_token_rejected",
            message: "Claude did not accept this token.",
            retryable: false,
            next_step: "Run `claude setup-token` again and paste the new token.",
        },
    },
    unverified: {
        status: 502,
        detail: {
            code: "subscription_token_unverified",
            message: "Agenta could not check this token with Claude.",
            retryable: true,
            next_step: "Try again in a moment.",
        },
    },
}

/** Answer the token route as `answer` says; every other request goes to the real fetch. */
const useTokenRoute = (answer: TokenAnswer) => {
    useEffect(() => {
        const realFetch = window.fetch
        window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : String(input)
            if (!url.includes("subscription-token")) return realFetch(input, init)
            if (answer === "pending") return new Promise<Response>(() => undefined)
            const {status, detail} = ANSWERS[answer]
            return Promise.resolve(
                new Response(JSON.stringify({detail}), {
                    status,
                    headers: {"Content-Type": "application/json"},
                }),
            )
        }) as typeof window.fetch
        return () => {
            window.fetch = realFetch
        }
    }, [answer])
}

const claude = (loginState: string): ProviderConnection => ({
    id: "story-claude",
    slug: "claude",
    name: "Claude",
    kind: "anthropic",
    title: "Claude",
    secretKind: "subscription_provider" as SecretKind,
    models: ["default", "sonnet", "haiku"],
    harnesses: ["claude"],
    hasStoredCredential: loginState === "ready",
    subscription: {provider: "claude", loginState},
    source: {name: "Claude", provider: "claude"} as ProviderConnection["source"],
})

/** Opens the token view once, like a click on Claude. */
const OpenTokenView = ({connectionId}: {connectionId: string}) => {
    const stack = useViewStack()
    useEffect(() => {
        void stack.open(
            subscriptionTokenView,
            {provider: "claude", connectionId},
            {kind: "project"},
        )
    }, [])
    return null
}

interface StageProps {
    connected: boolean
    answer: TokenAnswer
}

const Stage = ({connected, answer}: StageProps) => {
    useTokenRoute(answer)
    const connection = claude(connected ? "ready" : "pending_login")
    return (
        <ProviderOwnersContext.Provider value={[{kind: "project", connections: [connection]}]}>
            <div className="flex h-[640px] w-[440px] flex-col border border-solid border-border">
                <ViewStackHost>
                    <OpenTokenView connectionId={connection.id} />
                </ViewStackHost>
            </div>
        </ProviderOwnersContext.Provider>
    )
}

const meta = {
    title: "@agenta/entity-ui/SecretProvider/SubscriptionToken",
    component: Stage,
    parameters: {layout: "centered", agenta: {} satisfies AgentaDataParameters},
    args: {connected: false, answer: "pending"},
    argTypes: {
        answer: {control: "inline-radio", options: ["pending", "rejected", "unverified"]},
    },
} satisfies Meta<typeof Stage>

export default meta
type Story = StoryObj<typeof meta>

const TOKEN = "sk-ant-oat01-story-token"

/** Type a token into the paste field and press Connect. */
const submitToken = async (canvasElement: HTMLElement) => {
    const screen = within(canvasElement.ownerDocument.body)
    await userEvent.type(await screen.findByPlaceholderText("sk-ant-oat01-…"), TOKEN)
    await userEvent.click(await screen.findByRole("button", {name: "Connect"}))
}

const openReplace = async (canvasElement: HTMLElement) => {
    const screen = within(canvasElement.ownerDocument.body)
    await userEvent.click(await screen.findByRole("button", {name: "Replace token"}))
}

export const ViewEmpty: Story = {}

export const ViewChecking: Story = {
    play: ({canvasElement}) => submitToken(canvasElement),
}

export const ViewRefused: Story = {
    args: {answer: "rejected"},
    play: ({canvasElement}) => submitToken(canvasElement),
}

export const ViewUnverified: Story = {
    args: {answer: "unverified"},
    play: ({canvasElement}) => submitToken(canvasElement),
}

export const ViewConnected: Story = {args: {connected: true}}

export const ViewReplace: Story = {
    args: {connected: true},
    play: ({canvasElement}) => openReplace(canvasElement),
}
