# Lead response time starts at assignment, so routing delays never show. This queue starts the clock at create date.

Paste a CRM contact export and this Apps Script lists the new leads past your response window, the ones touched late, the ones about to breach and the ones the export cannot time, counted in business minutes.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/crm-speed-to-lead-breach-queue/](https://ockhira.com/blog/crm-speed-to-lead-breach-queue/)

## What it covers

One CRM contact export goes in, and a queue of new leads past, near or untimeable against the response window comes out. The script reads only the tab you paste, never contacts the CRM, and never assigns, notifies or edits anything.

## Files

- `crm-speed-to-lead-breach-queue.contacts-sample.csv`
- `crm_speed_to_lead_breach_queue.gs`

## Run it safely

Open a copy of the Sheet (or a fresh test Sheet), paste the script into Extensions > Apps Script, and run it once by hand. Read the output tab before you add a trigger or an email address.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
