# Gateway multi-account delta

## Purpose

Let one agent use several connections of one integration, and let the model choose the
account by a name the author sets.

## ADDED Requirements

### Requirement: Several entries for one integration
The agent's `tools` list SHALL accept two or more `gateway_connection` entries with the same provider and integration. Each such entry SHALL have an `account` name that matches `^[a-z0-9][a-z0-9_-]{0,31}$` and is unique among the entries of that integration. Two entries of one integration SHALL NOT name the same connection slug, and an integration SHALL have at most one entry with `connection.account_source: "user"`. An integration with one entry SHALL accept the entry with or without `account`.

#### Scenario: Two Gmail accounts
- **WHEN** the agent has a Gmail entry with `account: "work"` and slug `gmail-main-7mx`, and a Gmail entry with `account: "personal"` and slug `gmail-secondary-xyz`
- **THEN** the configuration SHALL be valid and each entry SHALL keep its own permission policy.

#### Scenario: Missing account name
- **WHEN** the agent has two Gmail entries and one of them has no `account`
- **THEN** the configuration SHALL be refused, and the error SHALL say that every entry of an integration with several entries needs an `account`.

#### Scenario: Same connection twice
- **WHEN** two Gmail entries name the same connection slug
- **THEN** the configuration SHALL be refused.

#### Scenario: Two user entries
- **WHEN** two Gmail entries both have `connection.account_source: "user"`
- **THEN** the configuration SHALL be refused.

#### Scenario: Existing single entry
- **WHEN** an agent saved before this change has one Gmail entry with no `account`
- **THEN** the configuration SHALL be valid and the run SHALL behave as before.

### Requirement: The account argument exists only for agents with account names
The `run_tool` runtime tool SHALL accept an optional `account` string when at least one entry of the agent has an `account`. The `run_tool` schema of any other agent and the `search_tools` schema SHALL stay unchanged.

#### Scenario: Agent without account names
- **WHEN** no entry of the agent has `account`
- **THEN** the derived `run_tool` and `search_tools` schemas SHALL equal today's schemas.

### Requirement: The model selects the account by name
For an integration whose entries carry `account`, `run_tool` SHALL require `account`, even when only one of those entries reaches the runner, and the runner SHALL route the call to the connection of that account. For an integration with one entry without `account`, the runner SHALL ignore a missing `account`.

#### Scenario: Run on the named account
- **WHEN** the model calls `run_tool` with `integration: "gmail"`, `account: "work"` and tool `SEND_EMAIL`
- **THEN** the runner SHALL check the policy of the `work` entry and SHALL send the call with the connection slug of the `work` entry.

#### Scenario: Account left out
- **WHEN** the model calls `run_tool` with `integration: "gmail"` and no `account`, and the agent has two Gmail accounts
- **THEN** the runner SHALL refuse the call without running it, and the refusal SHALL list `personal` and `work` and ask for `account`.

#### Scenario: One named account left after resolve
- **WHEN** the agent has Gmail accounts `personal` and `work`, the `work` connection is unavailable at run start, and the model calls `run_tool` for `gmail` with no `account`
- **THEN** the runner SHALL refuse the call and list `personal`, and SHALL NOT run it on `personal`.

#### Scenario: Account on an integration whose entry has no account
- **WHEN** the model passes `account: "work"` for `slack`, and the Slack entry has no `account`
- **THEN** the runner SHALL refuse the call as an unknown account and SHALL NOT run it.

#### Scenario: Unknown account
- **WHEN** the model passes `account: "sales"` and the agent has no such Gmail account
- **THEN** the runner SHALL refuse the call without running it, and the refusal SHALL say that the account is not configured and list the configured account names.

### Requirement: Permissions apply per account
The runner SHALL apply the compiled permission of the selected account's entry, and an approval SHALL cover only the account it was given for.

#### Scenario: Different permissions
- **WHEN** `SEND_EMAIL` is `allow` on `personal` and `deny` on `work`
- **THEN** a `run_tool` call on `work` SHALL be refused and a call on `personal` SHALL run.

#### Scenario: Approval card
- **WHEN** `SEND_EMAIL` is `ask` on `work`
- **THEN** the approval card SHALL show `gmail (work)` and the tool, and an approval SHALL NOT allow the same call on `personal`, because the approval identity hashes the full `run_tool` arguments, `account` included.

### Requirement: Search and prompt name the accounts
For an integration whose entries carry `account`, each search result SHALL list in `accounts` the account names where the tool is `allow` or `ask`, and the "Connected integrations" prompt section SHALL list the account names. `connected_integrations` SHALL stay a sorted list of plain integration names, one per integration. Results and prompt text for integrations without `account` SHALL keep today's shape.

#### Scenario: Search hit
- **WHEN** the model searches "send an email" and `SEND_EMAIL` is `allow` on `personal` and `deny` on `work`
- **THEN** the hit SHALL carry `accounts: ["personal"]`.

#### Scenario: Prompt section
- **WHEN** the agent has Gmail accounts `personal` and `work` and one Slack entry
- **THEN** the prompt SHALL list `gmail (personal, work)` and `slack`, and `connected_integrations` SHALL be `["gmail", "slack"]`.

### Requirement: Resolved policy keeps today's payload
The resolved gateway policy SHALL key an account entry by `<integration>:<account>` and SHALL add `integration` and `account` to that entry. The runner SHALL read an entry's integration from its `integration` field when present, else from its key, and SHALL NOT split the key. An entry without `account` SHALL keep its integration key and today's fields, so a run request for an agent without accounts SHALL be byte-identical to today.

#### Scenario: Agent without accounts
- **WHEN** an agent has one Gmail entry and one Slack entry and no `account`
- **THEN** `gatewayPolicy` SHALL equal today's golden payload.

#### Scenario: Unscoped search with accounts
- **WHEN** the agent has Gmail accounts `personal` and `work` and the model searches without `integration`
- **THEN** the search SHALL send one Gmail toolkit version keyed by `gmail`, and Gmail hits SHALL be returned.

#### Scenario: Older runner
- **WHEN** a runner without this change receives a policy with key `gmail:work`
- **THEN** a `run_tool` call for `gmail` SHALL be refused as not connected, and no tool SHALL run.

### Requirement: Change-set key per account
The change-set key of a `gateway_connection` entry with `account` SHALL be `gateway_connection:<provider>:<integration>:<account>`. The key of an entry without `account` SHALL stay `gateway_connection:<provider>:<integration>`.

#### Scenario: Builder adds an account to a single entry
- **WHEN** the agent has one Gmail entry without `account` and the builder adds a second Gmail entry with `account: "personal"`
- **THEN** the commit SHALL fail with `FINAL_VALIDATION_FAILED` and a message to remove the existing entry and add it again with `account`.

#### Scenario: Builder adds a second entry without account
- **WHEN** the agent has one Gmail entry without `account` and the builder adds a second Gmail entry without `account`
- **THEN** `add_item` SHALL fail with `ITEM_ALREADY_EXISTS` and a hint to remove the existing entry and add one entry per account.

#### Scenario: Builder adds a second account
- **WHEN** the builder agent adds a Gmail entry with `account: "personal"` to an agent that has a Gmail entry with `account: "work"`
- **THEN** `add_item` SHALL succeed and `replace_item` SHALL address each entry by its own key.

### Requirement: Playground shows one row per account
The playground tool list SHALL show one row per entry, labeled with the integration and the account. The add drawer SHALL offer to add another connection of an integration that is already on the agent, and SHALL prefill `account` on both entries from the connection names.

#### Scenario: Add a second Gmail
- **WHEN** the agent has Gmail on "Gmail (main)" and the author adds "Gmail (secondary)"
- **THEN** the list SHALL show two Gmail rows, the entries SHALL get `account` values `main` and `secondary`, and the author SHALL be able to rename each account.
