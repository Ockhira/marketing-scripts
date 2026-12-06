# Some hours and devices convert at twice your CPA. A weekly script finds them and says whether you can act.

Hour and device gaps hide inside campaign averages. This read-only Google Ads Script compares each device and block of hours with its own campaign and tells you what the bidding strategy lets you do about it.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-daypart-device-cpa-gap-script/](https://ockhira.com/blog/google-ads-daypart-device-cpa-gap-script/)

## What it covers

Campaign cost, clicks and conversions segmented by device and hour in, a weekly review queue out. The script never edits a bid adjustment, ad schedule or campaign setting.

## Files

- `google-ads-daypart-device-cpa-gap.config.example.json`
- `google_ads_daypart_device_cpa_gap_review.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
