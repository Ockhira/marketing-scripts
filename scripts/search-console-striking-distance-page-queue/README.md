# Which pages are closest to page one? A Search Console striking-distance queue.

Paste a Search Console query table and this Apps Script groups the queries ranking at positions 8 to 20 by page, then ranks the pages by the clicks at stake.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/search-console-striking-distance-page-queue/](https://ockhira.com/blog/search-console-striking-distance-page-queue/)

## What it covers

One Search Console query table goes in, and a ranked list of pages holding queries at positions 8 to 20 comes out. The script reads only the tab you paste, never contacts Search Console, and never edits a page.

## Files

- `search-console-striking-distance.query-page-sample.csv`
- `search_console_striking_distance_page_queue.gs`

## Run it safely

Open a copy of the Sheet (or a fresh test Sheet), paste the script into Extensions > Apps Script, and run it once by hand. Read the output tab before you add a trigger or an email address.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
