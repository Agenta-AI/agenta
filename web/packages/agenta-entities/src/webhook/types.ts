// Mirror of api/oss/src/core/webhooks/types.py
// IMPORTANT: Do not add fields that don't exist in the backend.

import type {AgentaApi} from "@agentaai/api-client"

// --- EVENT TYPES ----------------------------------------------------------- //

export type WebhookEventType = "environments.revisions.committed" | "webhooks.subscriptions.tested"

// --- SUBSCRIPTION SHAPES --------------------------------------------------- //

export interface WebhookSubscriptionData {
    url: string
    headers?: Record<string, string>
    payload_fields?: Record<string, unknown>
    auth_mode?: "signature" | "authorization"
    event_types?: WebhookEventType[]
}

export type WebhookProvider = "webhook" | "github"

export type GitHubDispatchType = "repository_dispatch" | "workflow_dispatch"

export interface WebhookFormValues {
    provider: WebhookProvider
    name?: string
    event_types?: WebhookEventType[]
    events?: WebhookEventType[]
    url?: string
    headers?: Record<string, string>
    header_list?: {key: string; value: string}[]
    auth_mode?: "signature" | "authorization"
    auth_value?: string
    github_sub_type?: GitHubDispatchType
    github_repo?: string
    github_pat?: string
    github_workflow?: string
    github_branch?: string
}

/** Typed flags (WP6): webhooks carry only `is_active` (no validity concept). */
export interface WebhookSubscriptionFlags {
    is_active?: boolean
}

/** Full subscription as returned by the backend */
export interface WebhookSubscription {
    id: string
    slug?: string
    name?: string
    description?: string
    tags?: AgentaApi.WebhookSubscriptionEdit["tags"]
    meta?: AgentaApi.WebhookSubscriptionEdit["meta"]
    created_at: string
    updated_at: string
    data: WebhookSubscriptionData
    flags?: WebhookSubscriptionFlags
    secret?: string
    secret_id?: string
}

// --- REQUEST BODIES -------------------------------------------------------- //

/** POST /api/webhooks/ */
export interface WebhookSubscriptionCreateRequest {
    subscription: {
        name?: string
        description?: string
        secret?: string
        data: {
            url: string
            event_types?: WebhookEventType[]
            headers?: Record<string, string>
            payload_fields?: Record<string, unknown>
            auth_mode?: "signature" | "authorization"
        }
    }
}

/** PUT /api/webhooks/{subscription_id}
 *  subscription.id MUST match the path param.
 *  Replaces the subscription: a field left out is cleared (`flags` resets to active). Only
 *  `secret` keeps its stored value.
 */
export interface WebhookSubscriptionEditRequest {
    subscription: {
        id: string
        name?: string
        description?: string
        tags?: AgentaApi.WebhookSubscriptionEdit["tags"]
        meta?: AgentaApi.WebhookSubscriptionEdit["meta"]
        flags?: WebhookSubscriptionFlags
        secret?: string
        data: {
            url: string
            event_types?: WebhookEventType[]
            headers?: Record<string, string>
            payload_fields?: Record<string, unknown>
            auth_mode?: "signature" | "authorization"
        }
    }
}

export type WebhookSubscriptionTestRequest =
    | ({
          subscription_id: string
          subscription?: undefined
      } & Partial<WebhookSubscriptionCreateRequest>)
    | ({subscription_id?: undefined} & WebhookSubscriptionCreateRequest)
    | ({subscription_id?: undefined} & WebhookSubscriptionEditRequest)

export interface WebhookDeliveriesQueryRequest {
    delivery?: {
        subscription_id?: string
        event_id?: string
        status?: {
            code?: string
        }
    }
    include_archived?: boolean
    windowing?: {
        limit?: number
        order?: "ascending" | "descending"
        cursor?: string
    }
}

// --- RESPONSE SHAPES ------------------------------------------------------- //

export interface WebhookSubscriptionResponse {
    count: number
    subscription?: WebhookSubscription
}

export interface WebhookSubscriptionsResponse {
    count: number
    subscriptions: WebhookSubscription[]
}

// --- DELIVERY SHAPES ------------------------------------------------------- //

export interface WebhookDeliveryResponseInfo {
    status_code?: number
    body?: string
}

export interface WebhookDeliveryData {
    event_type?: WebhookEventType
    url: string
    headers?: Record<string, string>
    payload?: Record<string, unknown>
    response?: WebhookDeliveryResponseInfo
    error?: string
}

export interface WebhookDeliveryStatus {
    message?: string
    type?: string
    code?: string
}

export interface WebhookDelivery {
    id: string
    status: WebhookDeliveryStatus
    data?: WebhookDeliveryData
    subscription_id: string
    event_id: string
    created_at: string
    updated_at: string
}

export interface WebhookDeliveryResponse {
    count: number
    delivery?: WebhookDelivery
}

export interface WebhookDeliveriesResponse {
    count: number
    deliveries: WebhookDelivery[]
}
