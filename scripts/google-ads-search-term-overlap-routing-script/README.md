# One search term served by two ad groups can cost twice as much per conversion in one. A weekly script lists the ad groups to block.

When one query is matched by keywords in several ad groups, the ad group that serves picks the ad, the landing page and the bid. This read-only Google Ads Script finds every query split across ad groups, names the one that converts it at the lowest cost, and lists the others still spending on it, each with an exact-match negative to review.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-ads-search-term-overlap-routing-script/](https://ockhira.com/blog/google-ads-search-term-overlap-routing-script/)

## What it covers

30 days of search terms by ad group, with cost, conversions and status, in; a weekly review queue of ad groups to block out. The script never adds a negative or changes a keyword, bid or ad group.

## Files

- `google-ads-search-term-overlap-routing-queue.config.example.json`
- `google_ads_search_term_overlap_routing_queue.gs`

## Run it safely

Paste it into Google Ads as a script and click Preview against one account. Read the log and any Sheet it writes. Schedule it only after the preview output looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
