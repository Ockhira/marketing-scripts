# AI Max can pay off in one ad group and leak money in the next. Judge it on the campaign average and you will miss both.

You switched AI Max on, the campaign CPA barely moved, and someone wants a verdict. Keep it or kill it? The average can hide an ad group where AI Max beats your keywords and another where it costs double. This monthly script compares the two inside every ad group, so you can switch it off only where it loses.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-ai-max-ad-group-cpa-script/](https://ockhira.com/blog/google-ads-ai-max-ad-group-cpa-script/)

## Files

- `google-ads-ai-max-ad-group-cpa-gap-review.config.example.json`
- `google_ads_ai_max_ad_group_cpa_gap_review.gs`

## Run it safely

The script only reads ad groups, search terms and keywords; it cannot switch AI Max off, add a negative or change a bid. Make the first run in Preview with the email and Sheet settings left blank.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
