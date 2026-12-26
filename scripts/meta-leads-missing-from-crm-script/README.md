# Meta charged you for leads your sales team never saw. Match the forms to your CRM before the data expires at 90 days.

Ads Manager says 52 leads and your CRM shows 41 new contacts. Some of that gap is harmless: people who were already contacts. Some of it is a person who asked for a call and heard nothing. Comparing totals can't tell you which is which. This script matches the leads one by one, lists the people to call, and names the form that stopped sending.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/meta-leads-missing-from-crm-script/](https://ockhira.com/blog/meta-leads-missing-from-crm-script/)

## Files

- `meta-lead-form-crm-gap-queue.crm-contacts-sample.csv`
- `meta-lead-form-crm-gap-queue.meta-leads-sample.csv`
- `meta_lead_form_crm_gap_queue.gs`

## Run it safely

The script reads two tabs you fill yourself and writes one; it cannot reach Meta or your CRM, add a contact or message a lead. Make the first run with the sample files in a private Sheet, and leave the email setting blank until the list looks right.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
