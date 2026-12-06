# Sitemap URLs that redirect, 404 or say noindex. A daily check that finds them before Search Console does.

A read-only Apps Script that fetches your robots.txt, your XML sitemap and every URL it lists, then names each URL the site itself contradicts and what to fix first.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/sitemap-url-indexability-heartbeat/](https://ockhira.com/blog/sitemap-url-indexability-heartbeat/)

## What it covers

Your robots.txt, XML sitemap and the public URLs it lists go in; a list of contradicted URLs and a daily summary come out. The script only reads public pages, writes to its own sheet, and never edits your site, sitemap or Search Console.

## Files

- `sitemap-url-indexability-heartbeat.robots-sample.txt`
- `sitemap-url-indexability-heartbeat.sitemap-sample.xml`
- `sitemap_url_indexability_heartbeat.gs`

## Run it safely

Open a copy of the Sheet (or a fresh test Sheet), paste the script into Extensions > Apps Script, and run it once by hand. Read the output tab before you add a trigger or an email address.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
