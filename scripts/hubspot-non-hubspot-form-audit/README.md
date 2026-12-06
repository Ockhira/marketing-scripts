# Audit HubSpot non-HubSpot forms before hidden source fields disappear

Scan exported HTML locally for hidden-field, email-input, submit-control, and JavaScript-bound submission risks before relying on source capture.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/hubspot-non-hubspot-form-audit/](https://ockhira.com/blog/hubspot-non-hubspot-form-audit/)

## Files

- `hubspot-non-hubspot-form-audit.config.example.json`
- `hubspot_non_hubspot_form_audit.py`

## Run it safely

This audit reads saved HTML. It does not log in to HubSpot, execute browser JavaScript, submit a form, or edit a page. Run it first on a few pages you know and confirm each flagged form by hand.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
