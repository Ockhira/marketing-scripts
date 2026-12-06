# Two primary actions can count one sale twice. A script lists the settings that inflate your conversions.

Duplicate primary actions and the wrong counting setting quietly change the conversions Smart Bidding learns from. This read-only Google Ads Script lists the conversion actions worth a second look.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-conversion-action-counting-audit-script/](https://ockhira.com/blog/google-ads-conversion-action-counting-audit-script/)

## What it covers

Conversion action settings and 30-day conversion volume in, a review list out. The script never edits a conversion action, its goal or its counting setting.

## Files

- `google-ads-conversion-action-counting-audit.config.example.json`
- `google_ads_conversion_action_counting_audit.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
