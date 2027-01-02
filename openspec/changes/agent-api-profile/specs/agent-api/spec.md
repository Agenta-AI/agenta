## ADDED Requirements

### Requirement: Select services at startup
The API SHALL start the existing agent services without initializing unrelated product services when the operator selects the agent profile.

#### Scenario: Conversation
- **WHEN** a user starts a session, sends a message, approves a tool and cancels a turn with billing, evaluations, test sets, prompt management and observability disabled
- **THEN** the existing endpoints process each action and replay the persisted transcript after restart

#### Scenario: Default deployment
- **WHEN** the profile is unset
- **THEN** all existing routes and lifecycle tasks start and shut down as before

#### Scenario: Unsafe configuration
- **WHEN** the profile is unknown or the agent profile conflicts with Stripe billing, wallets or API cost limits
- **THEN** startup fails before serving requests

### Requirement: Discover supported API operations
The API SHALL return the supported operation IDs to authenticated clients at GET /instance/operations.

#### Scenario: Disabled products
- **WHEN** the client asks for supported operations in the agent profile
- **THEN** the sorted operations include query_records and transition_interaction and exclude query_session_feedback and fetch_simple_application. The count equals the number of unique public operations. Disabled product routes are absent on both listeners, including /invocations and /preview/invocations. The API does not construct InvocationsService.

#### Scenario: Chat without feedback
- **WHEN** the API omits query_session_feedback, query_spans and fetch_trace from its operation list
- **THEN** chat hides the rating controls and trace drawer and skips feedback and trace requests
