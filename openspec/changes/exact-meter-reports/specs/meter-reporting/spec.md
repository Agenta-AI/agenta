## ADDED Requirements

### Requirement: The amount is saved before it is sent
The usage report job SHALL save the value an event reports up to before it sends the event to Stripe, and SHALL NOT send an event whose amount it could not save.

#### Scenario: The amount cannot be saved
- **WHEN** the write of the amount fails, or the row changed since it was read
- **THEN** no event is sent for that meter, and a later pass reports it

### Requirement: A repeated event carries the same amount
The usage report job SHALL send a saved amount again, unchanged and under the same identifier, until it has recorded the event as delivered.

#### Scenario: The save after the send fails
- **WHEN** Stripe counts 361 traces, saving `synced` fails, and 359 more traces arrive before the next run
- **THEN** the next run sends 361 again under the same identifier, takes "already exists" as delivered, and sends 359 under a new identifier

#### Scenario: Stripe counts the event but no response arrives
- **WHEN** the call to Stripe fails after Stripe counted the event, and usage grows before the next run
- **THEN** Stripe's total equals the meter's value after the next run

#### Scenario: The event never reached Stripe
- **WHEN** the call fails before Stripe counted the event, and usage grows before the next run
- **THEN** the next run delivers the saved amount and then the rest, and Stripe's total equals the meter's value
