# PayU pickup settlement rollout

## Before activation

1. Confirm PayU has enabled post-payment absolute splits for the parent account and onboarded each restaurant. Verify the child key and numeric child MID together in the corresponding PayU environment.
2. Apply [migration 025](supabase/migrations/025_claim_payu_pickup.sql) after 024 in a staging database. Deploy the matching backend with split processing disabled until configuration is ready.
3. In staging use PAYMENT_GATEWAY=payu, PAYMENT_MODE=sandbox and PAYU_MODE=test. Set the parent key and salt on the server. Set PAYU_CHILD_MIDS to a JSON object mapping child keys to MID strings, e.g. {"EXAMPLE_CHILD":"123456"}. Keep all credentials and mappings outside client code.
4. Set PAYU_SPLIT_ENABLED=true in staging, redeploy and configure one test restaurant as payu_split with its verified key. Keep other restaurants on ledger_manual.
5. Complete a sandbox payment, arrive as the assigned driver and scan the signed pickup QR. Verify the parent capture, child share, retained amount, and release in PayU. Repeat the scan and verify only one split exists. Check the order creation date in IST in Finance. Verify both the release and eventual bank settlement separately.
6. Only after sandbox verification, repeat the migration and configuration with production credentials, PAYMENT_MODE=live and PAYU_MODE=live. Verify one new order before enabling more restaurants. Never replay an existing manual settlement.

## Exceptions

- Fully wallet-funded orders use the ledger. If the PayU capture cannot cover the restaurant share, the automatic scan blocks for review. A missing child MID or mismatched capture also blocks the scan.
- A reserved pickup without a confirmed release reference needs investigation. Look up the parent PayU payment ID and the order code with the _REST suffix. Check whether the split exists and whether release was accepted. Do not send a second payment or rescan to retry a gateway timeout. Escalate unresolved cases to PayU with the transaction identifiers.
- Release acceptance remains pending in Finance until the bank settlement is confirmed and the UTR is recorded. No automatic bank-credit confirmation or automatic retry of uncertain releases is implemented.
- To pause new automatic payouts, disable the flag and redeploy. Review open orders before changing restaurant modes. Disabling the flag alone can block pickup for configured restaurants.

## Gateway references

- [Absolute split after transaction](https://docs.payu.in/docs/absolute-split-after-transaction-integration)
- [Release settlement](https://docs.payu.in/reference/release_settlement_api)
