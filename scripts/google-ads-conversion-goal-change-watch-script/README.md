# One flipped conversion setting can halve your Smart Bidding CPA on paper while every campaign stays the same. Check the goal setup every week.

CPA fell by half overnight, or jumped for no reason, and no campaign was touched. The cause could be the market, a bid, or what counts as a conversion. The last one gets missed, because nothing in the campaigns changed. This weekly script snapshots your goal setup and says what changed and which campaigns now bid toward something different.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-conversion-goal-change-watch-script/](https://ockhira.com/blog/google-ads-conversion-goal-change-watch-script/)

## Files

- `google-ads-conversion-goal-config-change-watch.config.example.json`
- `google_ads_conversion_goal_config_change_watch.gs`

## Run it safely

The script only reads conversion actions, goals and campaign cost and cannot change an action, goal, campaign, bid or budget; its only writes are a snapshot tab and a log tab in the Sheet you name. Make the first run in Preview with the Sheet and email settings blank.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
