# Part of your Shopping catalogue never gets shown. A weekly script lists which products, and why.

A product with no impressions has no row in the product report, so nobody sees it missing. This read-only Google Ads Script joins your Merchant Center catalogue to Shopping and Performance Max traffic and lists the eligible products that get none.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-shopping-zero-traffic-product-script/](https://ockhira.com/blog/google-ads-shopping-zero-traffic-product-script/)

## What it covers

The linked Merchant Center catalogue and product traffic in, a weekly review queue with proposed labels out. The script never edits a feed, label, listing group, product set or bid.

## Files

- `google-ads-shopping-zero-traffic-product-queue.config.example.json`
- `google_ads_shopping_zero_traffic_product_queue.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
