# One deleted line in robots.txt can block your whole site from Google, and the edit looks like a tidy-up. Check who can still crawl what.

Someone cleaned up robots.txt last week. It could be harmless, it could have opened your cart pages to Googlebot, or it could have shut Google out of everything. A line-by-line comparison shows the edit and leaves you to work out the effect. This script works out the effect, page by page and crawler by crawler, and emails you when an answer changes.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/robots-txt-monitoring-script/](https://ockhira.com/blog/robots-txt-monitoring-script/)

## Files

- `robots-txt-crawl-access-watch.watch-sample.csv`
- `robots_txt_crawl_access_watch.gs`

## Run it safely

The script only reads public robots.txt files and writes to its own Google Sheet; it cannot edit robots.txt, your site, your CDN or Search Console. Make the first run by hand with the email setting blank, and check two or three answers in Search Console before you install the trigger.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
