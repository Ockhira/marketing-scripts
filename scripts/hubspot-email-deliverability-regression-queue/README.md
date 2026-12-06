# Which HubSpot sends need a deliverability review? A regression queue that waits for the data.

Paste two HubSpot marketing-email exports and this Apps Script lists the sends whose bounce, spam-report or unsubscribe rate rose well above the prior baseline, and sets aside the ones too recent or too small to judge.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/hubspot-email-deliverability-regression-queue/](https://ockhira.com/blog/hubspot-email-deliverability-regression-queue/)

## What it covers

Two HubSpot marketing-email performance exports go in, and a ranked list of sends to review comes out. The script reads only the two tabs you paste, never contacts HubSpot, and never changes a list, a sender setting or a send.

## Files

- `hubspot-email-deliverability.current-sample.csv`
- `hubspot-email-deliverability.prior-sample.csv`
- `hubspot_email_deliverability_regression_queue.gs`

## Run it safely

Open a copy of the Sheet (or a fresh test Sheet), paste the script into Extensions > Apps Script, and run it once by hand. Read the output tab before you add a trigger or an email address.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
