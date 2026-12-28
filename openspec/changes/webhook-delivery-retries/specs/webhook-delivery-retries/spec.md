## ADDED Requirements

### Requirement: Failed deliveries are sent again

The system SHALL send a delivery again when the receiver answers 5xx, does not answer in time or cannot be reached, up to five more times, after 10 seconds, 1 minute, 5 minutes, 30 minutes and 2 hours.

#### Scenario: The receiver comes back

- **WHEN** the receiver answers 503, then times out, then accepts the third request
- **THEN** it gets three requests with the same body and the same `Idempotency-Key`

#### Scenario: The receiver stays down

- **WHEN** every request fails
- **THEN** the receiver gets six requests and no more

#### Scenario: The secret cannot be opened right now

- **WHEN** a new try cannot open the secret because of a temporary failure
- **THEN** it counts as a failed request, and the next try is made

#### Scenario: An answer that is no server error

- **WHEN** the receiver answers 3xx or 4xx, or the address is refused
- **THEN** no new try is made

### Requirement: One record shows the state of a delivery

The system SHALL keep one record per subscription and event, with the status message `retrying` while a new try waits, and `success`, `failed` or `skipped` at the end.

#### Scenario: The last try fails

- **WHEN** the sixth request fails
- **THEN** one record exists for the event, with `failed` and the last error

#### Scenario: Only the record cannot be written

- **WHEN** the receiver accepted the request and the record cannot be written
- **THEN** the event is not sent again

### Requirement: A new try follows the subscription

The system SHALL read the subscription again for each new try.

#### Scenario: The address changed during the wait

- **WHEN** the user changes the address after the first failure
- **THEN** the next try goes to the new address

#### Scenario: The webhook was stopped or deleted during the wait

- **WHEN** the user stops the webhook
- **THEN** nothing is sent, and the record says `skipped`
- **WHEN** the user deletes the webhook
- **THEN** nothing is sent
