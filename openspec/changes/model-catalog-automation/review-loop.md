<!-- review-loop: design=f22e47087c83 lenses=simplify,naming -->

**Review loop result** for the design `f22e47087c83` (repo commit `e0b6ee3a2e`). Simplify: 5 rounds (Codex); the orchestrator's change to decision 3 reopened the loop after round 2. Naming: 3 rounds (round 1 Opus and Codex, round 2 Codex, round 3 Opus).

| Lens | Final rating |
| --- | --- |
| Simplify | Low (round 5) |
| Naming | Medium (round 3); its findings are fixed below, and the loop stopped at its 3-round limit, so the fixes were not reviewed again |

**Fixed:**
- Billed rates are derived from the stored vendor price times 1.05; a row stores only its start date and vendor price.
- The docs credit table has a "From" column, and its test does not read today's date.
- The run check separates `selected_model`, `model_substituted` (decided by the runner) and `answered_model`, and never compares ids across spellings.
- "Built-in" is only the route; models Pi ships are "bundled". The vendor table is `VENDOR_TOKEN_RATES`; `token_rates_for()` returns billed rates.
- The three spellings of one model and the one provider map pair are named in D2.
- Checks are `run_cost_set`, `catalog_price_set`, `catalog_context_window_set`; scripts are `generate_pi_catalog.py` and `check_model_runs.py`; other field and status names aligned.
- `answered_model` is documented as independent evidence only on Pi with a reported response model; the Codex cost source stays unchanged.

**Left on purpose:**
- `schema_version` stays a string in the existing SDK catalog envelope and is an integer in the new files: changing the SDK envelope is out of scope.
