# Build a Microsoft Clarity friction review queue

Rank URL-level friction signals from a saved export while every replay, diagnosis, and website change remains with a human reviewer.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/microsoft-clarity-friction-review-queue/](https://ockhira.com/blog/microsoft-clarity-friction-review-queue/)

## Files

- `clarity_friction_queue.py`
- `microsoft-clarity-friction-review-queue.config.example.json`

## Run it safely

The script reads a saved Clarity URL export. It does not request a token, call the API, watch recordings, or change a website. Run it on one real export and read the queue before you schedule anything.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
