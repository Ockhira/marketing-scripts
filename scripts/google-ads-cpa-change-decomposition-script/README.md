# Your Google Ads CPA can rise when no campaign gets worse. Split the change before you touch a bid.

Your CPA went up last week, and you need a reason before anyone moves a budget. There are only three places the change can come from: you paid more per click, fewer clicks converted, or clicks moved toward campaigns that convert worse. The third is a budget decision, and no bid change will fix it. This weekly script tells you how much each part carried, and which campaigns did it.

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
