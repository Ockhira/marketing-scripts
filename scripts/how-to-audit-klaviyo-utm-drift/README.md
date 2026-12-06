# Audit Klaviyo UTM drift before the next send

Use a local CSV audit to flag legacy mediums, missing UTM fields, and broken link schemes before they distort GA4 or break a send.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/how-to-audit-klaviyo-utm-drift/](https://ockhira.com/blog/how-to-audit-klaviyo-utm-drift/)

## Files

- `klaviyo-utm-drift-audit.config.example.json`
- `klaviyo_utm_drift_audit.py`

## Run it safely

This script reads exported link rows and cannot access Klaviyo, send a campaign, edit a flow, or change GA4. Run it on the links of one message before the next send and fix what it flags in Klaviyo by hand.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
