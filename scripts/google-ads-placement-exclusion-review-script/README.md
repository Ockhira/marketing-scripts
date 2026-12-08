# Display placements get judged one campaign at a time. A weekly Google Ads script ranks every app, site and channel against its own campaign's CPA.

The "Where ads showed" report lists the sites, apps and YouTube channels your Display, Video and Demand Gen ads ran on, but deciding what to exclude means sorting it by hand and comparing each row with the campaign's cost per conversion. This read-only Google Ads Script does that comparison every week, skips what you already excluded, and says whether each exclusion belongs on one campaign or the account list.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-placement-exclusion-review-script/](https://ockhira.com/blog/google-ads-placement-exclusion-review-script/)

## Files

- `google-ads-placement-exclusion-review-queue.config.example.json`
- `google_ads_placement_exclusion_review_queue.gs`

## Run it safely

The script only reads placement, campaign and exclusion reports and cannot add an exclusion or change a campaign. Make the first run in Preview with the email and Sheet settings blank.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
