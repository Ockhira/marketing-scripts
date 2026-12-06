# How to detect Brevo deliverability drops by recipient domain

One sample Gmail row fell 8 percentage points while the other providers barely moved. A local Python check turns that change into a review queue.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/brevo-domain-deliverability-alert/](https://ockhira.com/blog/brevo-domain-deliverability-alert/)

## Files

- `brevo-domain-deliverability-alert.config.example.md`
- `brevo_domain_deliverability_alert.py`

## Run it safely

This audit runs on your own machine against exported campaign reports. It does not connect to Brevo, send email, alter contacts, or suppress recipients. Run it first on two exports you already understand and check every flag by hand before you act on one.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
