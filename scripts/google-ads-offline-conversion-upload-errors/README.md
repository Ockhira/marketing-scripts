# Google Ads offline conversion upload errors: check the file before you upload

Google publishes every rule it rejects rows against. A Sheet template applies all 25 of them to your upload file while you can still fix it.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-offline-conversion-upload-errors/](https://ockhira.com/blog/google-ads-offline-conversion-upload-errors/)

## Files

- `google-ads-offline-conversion-upload-preflight.sample-output.md`
- `google-ads-offline-conversion-upload-preflight.xlsx`
- `google-ads-offline-conversion-upload-sample.csv`
- `google_ads_offline_conversion_preflight.gs`

## Run it safely

The template checks a file before you upload it; it never uploads and never authenticates to Google Ads. Make a fresh copy, run it on one upload file, and check the flagged rows before you upload.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
