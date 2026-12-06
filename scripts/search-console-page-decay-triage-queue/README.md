# Which pages lost clicks, and why? A Search Console triage queue that names the cause.

Paste two Search Console Pages exports and this Apps Script ranks the pages that lost clicks, then says whether each loss looks like ranking, demand or click-through.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/search-console-page-decay-triage-queue/](https://ockhira.com/blog/search-console-page-decay-triage-queue/)

## What it covers

Two Search Console Pages exports go in, and a ranked list of declining pages comes out. The script reads only the two tabs you paste, never contacts Search Console, and never edits a page.

## Files

- `search-console-page-decay-triage.current-sample.csv`
- `search-console-page-decay-triage.prior-sample.csv`
- `search_console_page_decay_triage_queue.gs`

## Run it safely

Open a copy of the Sheet (or a fresh test Sheet), paste the script into Extensions > Apps Script, and run it once by hand. Read the output tab before you add a trigger or an email address.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
