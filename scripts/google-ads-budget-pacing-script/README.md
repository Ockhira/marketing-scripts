# Google Ads budget pacing script: find overspend before month-end

A read-only Google Ads script that compares campaign spend with a directional monthly budget reference and writes the exceptions to a Google Sheet.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-budget-pacing-script/](https://ockhira.com/blog/google-ads-budget-pacing-script/)

## Files

- `google-ads-budget-pacing.js`

## Run it safely

The script reads spend and writes a report; it is built so that it cannot change a budget. Run it in Preview against one account and check the output before you schedule it.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
