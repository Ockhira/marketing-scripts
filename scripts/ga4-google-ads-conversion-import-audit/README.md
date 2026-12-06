# Audit GA4 conversion imports before Smart Bidding sees them

Compare saved GA4 key-event and Google Ads conversion-action metadata before relying on an import for reporting or bidding.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/ga4-google-ads-conversion-import-audit/](https://ockhira.com/blog/ga4-google-ads-conversion-import-audit/)

## Files

- `ga4-google-ads-conversion-import-audit.config.example.json`
- `ga4_google_ads_conversion_import_audit.py`

## Run it safely

This audit runs locally on configuration exports. It does not connect to Google or edit key events, conversion actions, account links, tags, or bidding. Run it first on a small export and review every queued action before you change anything.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
