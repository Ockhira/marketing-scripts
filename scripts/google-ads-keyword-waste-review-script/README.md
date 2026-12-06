# Keywords with clicks and no conversions keep billing. A weekly script ranks them against their own campaign's CPA.

Keyword-level spend hides inside campaign totals. This read-only Google Ads Script judges each keyword against its own campaign and lists the ones that took real clicks and real money without converting.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-keyword-waste-review-script/](https://ockhira.com/blog/google-ads-keyword-waste-review-script/)

## What it covers

Keyword performance and Search campaign totals in, a weekly review queue out. The script never pauses a keyword, edits a bid or match type, or adds a negative.

## Files

- `google-ads-keyword-waste-review.config.example.json`
- `google_ads_keyword_waste_review_queue.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
