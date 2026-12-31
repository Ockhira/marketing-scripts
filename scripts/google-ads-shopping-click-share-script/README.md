# Your best Shopping product may be winning one click in five while the budget feeds weaker ones. Check click share before you raise spend.

The campaign sits near its target, so nobody touches it. Or it's doing well and someone wants to raise the budget. Either way, one product inside it could be beating the target twice over and missing most of its clicks. This weekly script finds that product, and tells you whether budget or bids are holding it back.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-shopping-click-share-script/](https://ockhira.com/blog/google-ads-shopping-click-share-script/)

## Files

- `google-ads-shopping-product-click-share-headroom-queue.config.example.json`
- `google_ads_shopping_product_click_share_headroom_queue.gs`

## Run it safely

The script only reads product results, click share and campaign targets; it cannot change a budget, a ROAS target, a bid or a product group. Make the first run in Preview with the email and Sheet settings left blank.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
