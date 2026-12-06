# How to audit HubSpot source mismatches from a contact export

A local Python script that checks Original Traffic Source, Latest Traffic Source, drill-down fields, and Record Source before anyone edits a contact.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/hubspot-source-mismatch-audit-script/](https://ockhira.com/blog/hubspot-source-mismatch-audit-script/)

## What it covers

**Script verification completed 24 August 2026.** The downloadable version passed the sample export check, and its field mappings were reviewed against the HubSpot sources below.

## Files

- `hubspot-source-mismatch-audit.config.example.json`
- `hubspot_contacts_sample.csv`
- `hubspot_source_mismatch_audit.py`

## Run it safely

Run it on one export you already understand, with the sample config as your starting point. Read the output before you act on any row.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
