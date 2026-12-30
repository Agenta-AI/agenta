## 1. Storage

- [x] 1.1 Migration `ee0000000011`: nullable `meters.reporting`
- [x] 1.2 `MetersDAO.claim`, and `bump` clears `reporting`

## 2. Report job

- [x] 2.1 Save the amount before the send, resend a pending amount, and bump to the amount sent

## 3. Tests

- [x] 3.1 Report job against a stand-in for Stripe: failed save, lost response, event never delivered, failed claim
- [x] 3.2 `claim` and `bump` against Postgres
