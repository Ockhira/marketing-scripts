# Audit Shopify Markets canonicals and hreflang

Run a read-only HTML audit for self-canonical gaps, duplicate hreflang output, missing x-default tags, and repeated market metadata before you touch a live theme.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/shopify-markets-hreflang-audit/](https://ockhira.com/blog/shopify-markets-hreflang-audit/)

## Files

- `shopify-markets-hreflang-audit.config.example.json`
- `shopify-markets-hreflang-audit.sample-report.md`
- `shopify_markets_hreflang_audit.py`

## Run it safely

The script reads storefront HTML you save yourself and cannot change a Shopify store. Run it on a handful of pages first and check each finding in the page source.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
