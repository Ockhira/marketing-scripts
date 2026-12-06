# Check Customer Match freshness before audiences go quiet

Review list-status metadata locally to find stale, small, processing, or unattached Customer Match audiences without handling customer identifiers.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-customer-match-readiness-audit/](https://ockhira.com/blog/google-ads-customer-match-readiness-audit/)

## Files

- `google-ads-customer-match-readiness-audit.config.example.json`
- `google_ads_customer_match_readiness_audit.py`

## Run it safely

This audit reads status metadata only. It accepts no customer identifiers and never uploads, replaces, deletes, or targets a Customer Match list. Keep the export narrow, remove identifiers before sharing it, and review every finding before you act.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
