# Old URLs from your last migration still need their redirects. A daily check that names the ones that broke.

A read-only Apps Script that walks every old URL in your redirect map hop by hop each morning and lists the ones that now 404, serve the old page again, land on the wrong page, loop or chain.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/legacy-url-redirect-map-heartbeat/](https://ockhira.com/blog/legacy-url-redirect-map-heartbeat/)

## What it covers

Your redirect map (old URL, expected target, optional priority) goes in; a list of map rows that no longer land where mapped, with each hop, comes out. The script only reads public URLs, writes to its own sheet, and never edits your site, its redirect rules or Search Console.

## Files

- `legacy-url-redirect-map-heartbeat.map-sample.csv`
- `legacy_url_redirect_map_heartbeat.gs`

## Run it safely

Open a copy of the Sheet (or a fresh test Sheet), paste the script into Extensions > Apps Script, and run it once by hand. Read the output tab before you add a trigger or an email address.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
