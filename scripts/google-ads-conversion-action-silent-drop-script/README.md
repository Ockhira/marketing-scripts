# Google Ads conversion actions can stop recording overnight. A daily script flags them before bidding learns from the gap.

A site release, a tag manager publish or a broken import can silence one conversion action while spend carries on. This read-only Google Ads Script compares every action's latest days with the same weekday over the last four weeks, and lists the ones that went silent, dropped or doubled.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-conversion-action-silent-drop-script/](https://ockhira.com/blog/google-ads-conversion-action-silent-drop-script/)

## What it covers

Enabled conversion actions, five weeks of daily conversions by conversion date and account clicks in, a daily heartbeat and review list out. The script never changes a conversion action, goal or bid strategy.

## Files

- `google-ads-conversion-action-silent-drop-heartbeat.config.example.json`
- `google_ads_conversion_action_silent_drop_heartbeat.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
