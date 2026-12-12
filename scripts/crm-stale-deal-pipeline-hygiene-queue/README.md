# Your pipeline counts deals whose close date has already passed. A weekly sheet lists them by the amount at stake.

Paste a HubSpot deal export and this Apps Script lists the open deals past their close date, stuck in a stage past its limit, or with no next step booked, ranked by amount, with a roll-up per owner.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/crm-stale-deal-pipeline-hygiene-queue/](https://ockhira.com/blog/crm-stale-deal-pipeline-hygiene-queue/)

## Files

- `crm-stale-deal-pipeline-hygiene-queue.deals-sample.csv`
- `crm_stale_deal_pipeline_hygiene_queue.gs`

## Run it safely

The script reads only the tab you paste: it cannot reach HubSpot, close a deal, change a close date or move a stage. Make the first run on a copy of the Sheet with the sample export, and leave email_recipient blank until the queue looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
