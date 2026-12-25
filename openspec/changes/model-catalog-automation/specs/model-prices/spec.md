## ADDED Requirements

### Requirement: A shown price needs two agreeing sources

The generator SHALL set each price field of a catalog entry to a value that at least two of models.dev v2, LiteLLM and OpenRouter agree on within 1%, and SHALL leave the entry's price empty when no two agree.

#### Scenario: A promotion has ended
- **WHEN** on 2026-12-02 models.dev v2 gives Gemini 4 Argon $4 after its date rule, LiteLLM gives $4, and Pi gives $2
- **THEN** the catalog price is $4 input and the change list reports that Pi's price differs

#### Scenario: Only one source lists a new model
- **WHEN** only Pi and models.dev v2 list a model, and models.dev v2 has no price for it
- **THEN** the catalog entry's `pricing` is `null` and the runner entry has no `cost`

#### Scenario: OpenRouter models
- **WHEN** the model id starts with `openrouter/`
- **THEN** OpenRouter's own price counts as one of the sources

### Requirement: Price changes wait for approval

No price change, shown or billed, SHALL reach a release branch without a pull request that the owner approves.

#### Scenario: A daily price change
- **WHEN** the daily run finds a changed shown price
- **THEN** the change appears in the catalog pull request's table with old and new values, and the run does not merge the pull request

### Requirement: The API prices traces from reviewed data

The API image SHALL set `LITELLM_LOCAL_MODEL_COST_MAP=True`, so tracing uses the locked LiteLLM's bundled price file plus catalog prices, and SHALL NOT download LiteLLM's price file at start.

#### Scenario: An API start without network access to GitHub
- **WHEN** the API starts
- **THEN** LiteLLM loads its bundled price file and makes no request for the remote file

#### Scenario: The services container
- **WHEN** the services container starts
- **THEN** its LiteLLM price behavior is unchanged

### Requirement: Rate card rows have a start date

Each `VENDOR_TOKEN_RATES` model SHALL hold rows with `effective_from` and `vendor_rates`, and a charge SHALL use the billed rates of the latest row whose `effective_from` is on or before the measurement's `created_at` date in UTC.

#### Scenario: A change approved in advance
- **WHEN** Gemini 3.8 Flash has a row from 2026-10-14 and a row from 2027-01-01, and a measurement has `created_at` 2027-01-01T00:00:05Z
- **THEN** the charge uses the 2027-01-01 row

#### Scenario: A late redelivery
- **WHEN** a measurement created on 2026-12-31 is first processed on 2027-01-02
- **THEN** the charge uses the row in effect on 2026-12-31

#### Scenario: The version covers dates
- **WHEN** only a row's `effective_from` changes
- **THEN** `RATE_CARD_VERSION` changes

### Requirement: Billed rates stay at or above vendor cost times the markup

The rate card SHALL derive each billed field as the row's `vendor_rates` field times `VENDOR_MARKUP` (1.05), rounded up to a whole micro-dollar, and a unit test SHALL fail when any billed field of any row is below vendor cost times 1.05.

#### Scenario: Gemini 4 Argon
- **WHEN** a row has vendor input 4,000,000 micro-dollars per million
- **THEN** the billed input is 4,200,000 micro-dollars per million

#### Scenario: A rounding change that bills below the markup
- **WHEN** a change rounds a billed field down below vendor cost times 1.05
- **THEN** the test fails and names the model, the field and the date

### Requirement: The docs credit table equals the rate card

The docs table under "Agenta's included models" in `docs/docs/administration/billing/01-plans-and-credits.mdx` SHALL have a "From" column, and a unit test SHALL fail when its rows differ from the rate card rows, one per model and `effective_from`, at 10,000 micro-dollars per credit, rounded to the nearest credit, without reading today's date.

#### Scenario: A future row
- **WHEN** Gemini 3.8 Flash has a row from 2027-01-01
- **THEN** the docs table has a "Gemini 3.8 Flash" row with "From" "January 1, 2027" and that row's credits, next to the row of the earlier date

#### Scenario: The change day passes
- **WHEN** the test runs on 2027-01-02 with the same files
- **THEN** it gives the same result as on 2026-12-31

#### Scenario: A rate card change without docs
- **WHEN** a pull request changes a row's `vendor_rates` and not the docs table
- **THEN** the test fails

### Requirement: The cost check looks 30 days ahead

`check_rate_card.py` SHALL compare, for every rate card model and each day from today to 30 days later, the vendor price from models.dev v2 with the row in effect that day, and SHALL report `below_cost`, `below_cost_soon` with its date, and `vendor_changed`.

#### Scenario: A known increase
- **WHEN** on 2026-12-05 models.dev v2 has Gemini 3.8 Flash at $1.50 from 2027-01-01 and the rate card has no row for that date
- **THEN** the report lists `below_cost_soon` dated 2027-01-01 for Gemini 3.8 Flash

#### Scenario: Nothing to report
- **WHEN** every row is at or above vendor price times 1.05 for the next 30 days and every `vendor_rates` equals the vendor price
- **THEN** the report has no findings
