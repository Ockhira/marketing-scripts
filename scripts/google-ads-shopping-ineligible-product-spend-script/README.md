# Shopping spend on products that cannot show is easy to miss. A weekly script joins status to spend and lists them.

Product status sits in Merchant Center and spend sits in the product report. This read-only Google Ads Script joins the two and lists products that are still spending while not eligible, or that have left the feed.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-shopping-ineligible-product-spend-script/](https://ockhira.com/blog/google-ads-shopping-ineligible-product-spend-script/)

## What it covers

Product status and product spend in, a weekly review queue out. The script never edits a listing group, bid, label or feed.

## Files

- `google-ads-shopping-ineligible-product-spend.config.example.json`
- `google_ads_shopping_ineligible_product_spend_queue.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
