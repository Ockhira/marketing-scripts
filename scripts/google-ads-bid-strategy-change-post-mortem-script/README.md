# Did that target change work? A monthly script compares cost per conversion before and after, learning period excluded.

Bidding edits sit in change history for 30 days. This read-only Google Ads Script finds them, sets the learning days aside, and compares each campaign's cost per conversion before and after.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-bid-strategy-change-post-mortem-script/](https://ockhira.com/blog/google-ads-bid-strategy-change-post-mortem-script/)

## What it covers

Change history and daily campaign cost and conversions in, a monthly review queue out. The script never edits a campaign, bidding strategy, target or budget.

## Files

- `google-ads-bid-strategy-change-post-mortem.config.example.json`
- `google_ads_bid_strategy_change_post_mortem.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
