# GA4 can rank your best campaign third because its links were tagged three ways. Merge the spellings before you move its budget.

The campaign report is open and someone asks which one to cut. The answer might be the lowest row. It might also be that the lowest row is part of a better campaign, filed under another spelling. This script adds the spellings back together, shows the real order, and lists the live links that are still tagged wrong.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/ga4-utm-naming-audit-script/](https://ockhira.com/blog/ga4-utm-naming-audit-script/)

## Files

- `ga4-utm-variant-queue.rows-sample.csv`
- `ga4_utm_variant_queue.gs`

## Run it safely

The script reads GA4 with a read-only permission and writes two tabs in its own Sheet; it cannot change a link, an ad or a GA4 setting. Make the first run with the sample table, and leave the email setting blank until the list looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
