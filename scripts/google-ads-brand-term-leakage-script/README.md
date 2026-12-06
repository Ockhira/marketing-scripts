# Brand searches can hide inside your non-brand campaigns. A monthly script shows how much.

Brand clicks convert cheaply and are billed inside whichever campaign served them. This read-only Google Ads Script flags the brand terms in non-brand Search campaigns and restates each campaign's CPA without them.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-brand-term-leakage-script/](https://ockhira.com/blog/google-ads-brand-term-leakage-script/)

## What it covers

Search terms and campaign totals in, a monthly review queue out, using a brand list you supply. The script never edits a campaign, keyword, negative or budget.

## Files

- `google-ads-brand-term-leakage-queue.config.example.json`
- `google_ads_brand_term_leakage_queue.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
