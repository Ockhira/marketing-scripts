# Performance Max spend drifts between channels. A weekly script flags the shifts your results didn't follow.

Channel-level reporting tells you where a Performance Max campaign spent. This read-only Google Ads Script compares that split week against month and lists the channels that took more budget without bringing more results.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/performance-max-channel-spend-drift-script/](https://ockhira.com/blog/performance-max-channel-spend-drift-script/)

## Files

- `google_ads_performance_max_channel_spend_drift.gs`
- `performance-max-channel-spend-drift.config.example.json`

## Run it safely

The script reads reports only and never changes a campaign, asset group, budget or channel setting. Run it in Google Ads Preview first, read the log, and only then schedule it.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
