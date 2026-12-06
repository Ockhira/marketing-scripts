# Is this contact in your CRM twice? A near-duplicate queue for contact exports.

Paste a CRM contact export and this Apps Script groups the records whose emails differ only by case, spaces, a plus tag or Gmail dots, then ranks the groups that need a person first.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/crm-near-duplicate-contact-queue/](https://ockhira.com/blog/crm-near-duplicate-contact-queue/)

## What it covers

One CRM contact export goes in, and a ranked list of record groups sharing a mailbox comes out. The script reads only the tab you paste, never contacts the CRM, and never merges or edits a record.

## Files

- `crm-near-duplicate-contact-queue.contacts-sample.csv`
- `crm_near_duplicate_contact_queue.gs`

## Run it safely

Open a copy of the Sheet (or a fresh test Sheet), paste the script into Extensions > Apps Script, and run it once by hand. Read the output tab before you add a trigger or an email address.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
