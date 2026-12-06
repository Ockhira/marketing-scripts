# Google Ads conversion values can break while the conversion count looks fine. A daily script flags the change before value bidding learns from it.

Target ROAS and Maximize conversion value bid on whatever value arrives with each conversion. When a checkout release or an app update starts sending zero, the default value, cents instead of units or tax-inclusive totals, the count stays normal and nothing in the account complains. This read-only Google Ads Script compares each conversion action's value per conversion with its own previous four weeks and lists the ones that moved.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-conversion-value-drift-script/](https://ockhira.com/blog/google-ads-conversion-value-drift-script/)

## What it covers

35 days of conversions and conversion value per conversion action, plus each action's default-value setting, in; a daily list of actions whose value per conversion moved out. The script never changes a conversion action, value rule, goal or bid strategy.

## Files

- `google-ads-conversion-value-drift-heartbeat.config.example.json`
- `google_ads_conversion_value_drift_heartbeat.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
