# Two of your own pages are splitting the same query. Find them before you merge.

A read-only Python script that reads a Search Console query-page export, scores the queries where a second URL still owns real impressions and clicks, and writes a review queue. It changes nothing on your site.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/search-console-cannibalization-script/](https://ockhira.com/blog/search-console-cannibalization-script/)

## Files

- `gsc-query-conflict.config.example.json`
- `gsc_query_conflict_review.py`
- `gsc_query_page_sample.csv`

## Run it safely

The script reads a CSV you export yourself and writes two report files; it cannot change a Search Console property. Pilot it on one export before you act on anything it says.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
