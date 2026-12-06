# Audit Google Ads landing pages for dropped gclid

Use a local queue to catch redirects, rewrites, and 4xx pages before Google Ads clicks start leaking into the wrong dashboard.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-gclid-readiness-audit/](https://ockhira.com/blog/google-ads-gclid-readiness-audit/)

## What it covers

Exported landing pages in, a review queue out.

## Files

- `google-ads-gclid-readiness-audit.config.example.json`
- `google-ads-gclid-readiness-sample.csv`
- `google_ads_gclid_readiness_audit.py`

## Run it safely

Run it on one export you already understand, with the sample config as your starting point. Read the output before you act on any row.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
