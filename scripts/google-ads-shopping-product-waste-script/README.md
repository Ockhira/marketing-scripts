# Shopping products with clicks and no sales keep billing. A weekly script lists them before the month closes.

Product-level spend hides inside campaign totals. This read-only Google Ads Script sums each product across your Shopping campaigns and lists the ones that took real clicks and real money without converting.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-shopping-product-waste-script/](https://ockhira.com/blog/google-ads-shopping-product-waste-script/)

## What it covers

Product performance and Shopping campaign totals in, a weekly review queue out. The script never edits a listing group, bid, label or feed.

## Files

- `google-ads-shopping-product-waste.config.example.json`
- `google_ads_shopping_product_waste_queue.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
