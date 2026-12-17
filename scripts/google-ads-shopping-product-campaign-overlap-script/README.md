# Performance Max and Standard Shopping can serve the same product, and Ad Rank picks which one pays. A weekly script names the campaign that should own it.

When a product sits in a catch-all Shopping campaign, a category campaign and an all-products Performance Max campaign, Google decides which of them serves it, auction by auction. This read-only Google Ads Script finds every product served by more than one campaign, names the route with the best return as the owner, and prices what the other routes cost.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-shopping-product-campaign-overlap-script/](https://ockhira.com/blog/google-ads-shopping-product-campaign-overlap-script/)

## Files

- `google-ads-shopping-product-campaign-overlap-queue.config.example.json`
- `google_ads_shopping_product_campaign_overlap_queue.gs`

## Run it safely

The script only reads product performance per campaign and cannot change a listing group, product group, priority, bid, budget or feed. Make the first run in Preview with the email and Sheet settings blank.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
