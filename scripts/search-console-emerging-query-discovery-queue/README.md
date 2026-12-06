# Which queries are new this month? An emerging-query list from two Search Console exports.

Paste two Search Console query exports and this Apps Script lists the queries that did not appear last period or whose impressions have at least doubled, each with one next step.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/search-console-emerging-query-discovery-queue/](https://ockhira.com/blog/search-console-emerging-query-discovery-queue/)

## What it covers

Two Search Console query exports go in, and a ranked list of new and fast-rising queries comes out. The script reads only the tabs you paste, never contacts Search Console, and never edits a page.

## Files

- `search-console-emerging-query-discovery.current-sample.csv`
- `search-console-emerging-query-discovery.prior-sample.csv`
- `search_console_emerging_query_discovery_queue.gs`

## Run it safely

Open a copy of the Sheet (or a fresh test Sheet), paste the script into Extensions > Apps Script, and run it once by hand. Read the output tab before you add a trigger or an email address.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
