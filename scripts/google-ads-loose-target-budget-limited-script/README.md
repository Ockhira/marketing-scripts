# Budget-limited Target CPA campaigns now bid toward the target you set. A weekly script lists the ones set too loose.

Since 17 August 2026, a Target CPA or Target ROAS campaign that is limited by budget drifts toward its stated target and away from the better figure it was hitting. This read-only Google Ads Script lists the exposed campaigns every week, portfolio targets included, and shows which ones have already started to drift.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-loose-target-budget-limited-script/](https://ockhira.com/blog/google-ads-loose-target-budget-limited-script/)

## What it covers

Campaign bid strategies, targets, budget status and 60 days of cost and conversions in, a weekly review queue out. The script never changes a target, budget or bid strategy.

## Files

- `google-ads-loose-target-budget-limited-queue.config.example.json`
- `google_ads_loose_target_budget_limited_queue.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
