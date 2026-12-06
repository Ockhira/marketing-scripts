# Audit Shopify and GA4 purchase records before tracking changes

Use a local reconciliation queue to find duplicate purchase paths, missing transaction IDs, and revenue mismatches before you edit production tracking.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/shopify-ga4-purchase-reconciliation-audit/](https://ockhira.com/blog/shopify-ga4-purchase-reconciliation-audit/)

## Files

- `shopify-ga4-purchase-reconciliation-audit.config.example.json`
- `shopify-ga4-purchase-reconciliation-sample-ga4.csv`
- `shopify-ga4-purchase-reconciliation-sample-shopify.csv`
- `shopify_ga4_purchase_reconciliation_audit.py`

## Run it safely

The script reads exported files and cannot change Shopify, GA4, Google Tag Manager, or a live purchase event. Run it on a short date range first and check the flagged orders by hand before you change tracking.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
