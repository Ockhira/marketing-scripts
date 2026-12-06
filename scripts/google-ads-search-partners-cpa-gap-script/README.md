# Search Partners can cost more per conversion than Google Search in the same campaign. A monthly script shows where.

Partner traffic is billed inside the campaign average. This read-only Google Ads Script compares each campaign's Search Partners cost per conversion with its own Google Search figure and lists the gaps.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-search-partners-cpa-gap-script/](https://ockhira.com/blog/google-ads-search-partners-cpa-gap-script/)

## What it covers

Campaign cost, clicks and conversions segmented by ad network in, a monthly review queue out. The script never edits a campaign network setting, bid or budget.

## Files

- `google-ads-search-partners-cpa-gap.config.example.json`
- `google_ads_search_partners_cpa_gap_review.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
