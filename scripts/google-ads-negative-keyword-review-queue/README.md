# How to build a Google Ads negative keyword review queue from a search terms export

Use Google Ads' own search terms report as the input, keep every exclusion manual, and pilot the queue on a 30-day export before you touch a live campaign.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-negative-keyword-review-queue/](https://ockhira.com/blog/google-ads-negative-keyword-review-queue/)

## Files

- `google-ads-negative-keyword-queue.config.example.json`
- `google_ads_negative_keyword_queue.py`
- `google_ads_search_terms_sample.csv`

## Run it safely

The script reads an export and writes a review queue; it is built so that it cannot change an account. Pilot it on one export and review every row before you add a negative keyword.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
