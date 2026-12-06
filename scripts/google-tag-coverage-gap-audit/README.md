# Audit Google tag coverage gaps before changing site code

Use a local audit to separate real Google tag install gaps from low-traffic pages, URL variants, and ghost rows before you change a template.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/google-tag-coverage-gap-audit/](https://ockhira.com/blog/google-tag-coverage-gap-audit/)

## Files

- `google-tag-coverage-gap-audit.config.example.json`
- `google_tag_coverage_gap_audit.py`

## Run it safely

This audit reads exported coverage data and mirrored HTML only. It cannot access Google products or edit site code. Run it first on a small set of URLs and confirm each gap by hand before you change site code.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
