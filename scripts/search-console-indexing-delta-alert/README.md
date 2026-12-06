# Search Console indexing changes are a queue problem. Build the queue first.

A read-only Python script that compares two exported Page indexing snapshots and ranks new issue URLs, reason changes, and resolved pages for manual review.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/search-console-indexing-delta-alert/](https://ockhira.com/blog/search-console-indexing-delta-alert/)

## What it covers

Exported CSVs in, a review queue out.

## Files

- `search-console-indexing-delta-alert.config.example.json`
- `search_console_indexing_delta_alert.py`

## Run it safely

The script reads CSV files you export and writes local report files. It has no connection or write path to Search Console. Pilot it on one pair of exports before you automate anything.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
