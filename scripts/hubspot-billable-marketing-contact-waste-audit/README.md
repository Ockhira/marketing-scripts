# HubSpot bills unsubscribed and bounced marketing contacts until the update date. This audit lists them before it.

Paste a HubSpot contact export and this Apps Script lists the marketing contacts that can never receive marketing email, holds the ad-audience members for a decision, and projects your count at the next update date.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/hubspot-billable-marketing-contact-waste-audit/](https://ockhira.com/blog/hubspot-billable-marketing-contact-waste-audit/)

## What it covers

One HubSpot contact export goes in, and a list of billed marketing contacts who cannot receive marketing email comes out, with a projection for the next update date. The script reads only the tab you paste, never contacts HubSpot, and never changes a marketing status.

## Files

- `hubspot-billable-marketing-contact-waste-audit.contacts-sample.csv`
- `hubspot_billable_marketing_contact_waste_audit.gs`

## Run it safely

Open a copy of the Sheet (or a fresh test Sheet), paste the script into Extensions > Apps Script, and run it once by hand. Read the output tab before you add a trigger or an email address.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
