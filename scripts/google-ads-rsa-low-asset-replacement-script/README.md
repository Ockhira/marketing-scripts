# Google rates RSA headlines Low one ad at a time. A weekly script ranks every Low asset in the account by the spend behind it.

The Low, Good and Best ratings on responsive search ad assets sit inside each ad's asset report, so the Low ones in your busiest ads wait until someone opens that ad. This read-only Google Ads Script lists every enabled Low headline and description across your Search ads, ranked by how much of the ad's cost went through impressions that showed it, with pinned and minimum-count cases flagged first.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-rsa-low-asset-replacement-script/](https://ockhira.com/blog/google-ads-rsa-low-asset-replacement-script/)

## What it covers

30 days of responsive search ad asset ratings, pins and impressions, plus each ad's cost, in; a weekly list of Low-rated assets to replace out. The script never adds, removes, pins or edits an asset or an ad.

## Files

- `google-ads-rsa-low-asset-replacement-queue.config.example.json`
- `google_ads_rsa_low_asset_replacement_queue.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
