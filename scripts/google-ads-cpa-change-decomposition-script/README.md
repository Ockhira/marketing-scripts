# Every CPA change splits into cost per click, conversion rate and campaign mix. A weekly Google Ads script states the split.

When account CPA moves, someone asks why, and the answer usually takes an hour of period comparisons. Cost per conversion is cost per click divided by conversion rate, so the change splits exactly into three parts. This read-only Google Ads Script states that split every week, ranks the campaigns behind it, and says when the move is too small to call at your volume.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-cpa-change-decomposition-script/](https://ockhira.com/blog/google-ads-cpa-change-decomposition-script/)

## Files

- `google-ads-cpa-change-decomposition-brief.config.example.json`
- `google_ads_cpa_change_decomposition_brief.gs`

## Run it safely

The script only reads campaign cost, clicks and conversions and cannot change a bid, budget, target or campaign. Make the first run in Preview with the email and Sheet settings blank.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
