# Audit GA4 referral drift before changing attribution settings

Compare two saved referral exports locally, then test the journey behind any owned, checkout, or authentication-domain referral.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/ga4-unwanted-referral-drift-audit/](https://ockhira.com/blog/ga4-unwanted-referral-drift-audit/)

## Files

- `ga4-unwanted-referral-drift-audit.config.example.json`
- `ga4_unwanted_referral_drift_audit.py`

## Run it safely

This audit runs locally on exports. It does not sign in to Analytics or modify referral, tag, consent, redirect, or cross-domain settings. Run it first on two exports and a short list of domains you know, and review every row before you change a setting.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
