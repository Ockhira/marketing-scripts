# Converting search terms you never targeted keep paying. A weekly script lists the ones worth a keyword.

Your search terms report shows queries that converted through broad or phrase match and were never added. This read-only Google Ads Script lists the ones that converted at an acceptable cost and have no enabled keyword to call their own.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-converting-search-term-harvest-script/](https://ockhira.com/blog/google-ads-converting-search-term-harvest-script/)

## What it covers

Search terms, keywords and campaign totals in, a weekly review queue out. The script never adds a keyword, changes a bid or edits any setting.

## Files

- `google-ads-converting-search-term-harvest.config.example.json`
- `google_ads_converting_search_term_harvest_queue.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
