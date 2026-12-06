# Audit Google Ads AI Max URL control before changing campaign settings

Read a saved campaign export locally to find URL-expansion, pinning, tracking-template, and migration review cases before a live edit.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-ai-max-control-audit/](https://ockhira.com/blog/google-ads-ai-max-control-audit/)

## Files

- `google-ads-ai-max-control-audit.config.example.json`
- `google_ads_ai_max_control_audit.gs`
- `google_ads_ai_max_control_audit.py`

## Run it safely

This audit runs locally on exports. It does not sign in to Google Ads, edit campaigns, or spend budget. Run it first on one account's exports and review every row before you change a campaign.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
