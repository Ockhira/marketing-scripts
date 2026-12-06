# Your Shopping labels go stale the week you set them. A script lists the products that changed tier.

Splitting Shopping or Performance Max campaigns by product performance only works while the labels match the numbers. This read-only Google Ads Script tiers every advertised product against your ROAS target and lists only the labels that should change.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-shopping-product-performance-tier-script/](https://ockhira.com/blog/google-ads-shopping-product-performance-tier-script/)

## What it covers

Product cost, clicks, conversions and conversion value plus the current custom label in, a list of proposed label changes out. The script never edits a feed, label, listing group, product set, bid or budget.

## Files

- `google-ads-shopping-product-performance-tier-queue.config.example.json`
- `google_ads_shopping_product_performance_tier_queue.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
