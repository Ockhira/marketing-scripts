# How to audit GA4 Unassigned and (not set) traffic with a local script

A read-only workflow for catching traffic-source drift before the next channel review turns into manual cleanup.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/ga4-unassigned-traffic-audit-script/](https://ockhira.com/blog/ga4-unassigned-traffic-audit-script/)

## Files

- `ga4-unassigned-audit.config.example.json`
- `ga4_traffic_acquisition_sample.csv`
- `ga4_unassigned_audit.py`

## Run it safely

The script reads an export you download yourself and cannot change a GA4 property. Pilot it on one export and check its rows before you act on anything it says.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
