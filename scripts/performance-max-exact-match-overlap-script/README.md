# Performance Max can win searches you hold as exact match keywords. Add a negative before you find out why, and you may lose the search entirely.

You open the search terms report and Performance Max is spending on a term you already bid on. The reflex is to add a negative. But an eligible exact match keyword is supposed to come first, so something probably stopped yours: a pause, a disapproval, an empty budget. This weekly script names the visible reason for each term, so you fix that first.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/performance-max-exact-match-overlap-script/](https://ockhira.com/blog/performance-max-exact-match-overlap-script/)

## Files

- `google_ads_performance_max_exact_match_overlap_queue.gs`
- `performance-max-exact-match-overlap-queue.config.example.json`

## Run it safely

The script only reads search terms, keywords and campaign settings; it cannot add a negative, unpause a keyword or change a budget. Make the first run in Preview with the email and Sheet settings left blank.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
