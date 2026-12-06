# Has a GA4 key event gone quiet? A daily heartbeat for the events you bid on.

A free Apps Script reads your GA4 key event counts every day, compares each recent day with the same weekday over the last 28 days, and tells you which event went silent or fell far below usual, and whether traffic held.

The full write-up, with the reasoning and a worked example, is on the Ockhira blog: [https://ockhira.com/blog/ga4-key-event-silent-drop-heartbeat/](https://ockhira.com/blog/ga4-key-event-silent-drop-heartbeat/)

## What it covers

Daily counts for the key events you name, plus sessions, come in from GA4; a status per event and a heartbeat line go out to this sheet. The script reads GA4 with a read-only scope and never changes a tag, a property or a key event setting.

## Files

- `ga4-key-event-silent-drop-heartbeat.events-sample.csv`
- `ga4_key_event_silent_drop_heartbeat.gs`

## Run it safely

Open a copy of the Sheet (or a fresh test Sheet), paste the script into Extensions > Apps Script, and run it once by hand. Read the output tab before you add a trigger or an email address.

- Read the code before you run it, and check what it reads and what it writes.
- Keep exports that hold customer or personal data out of shared folders and out of issues.
- Treat every output row as a prompt for a human decision, not an instruction to change an account.
- Provided as-is under the MIT licence. If a platform change breaks it, open an issue.

## Licence

MIT. Copyright (c) 2026 Ockhira. See [LICENSE](../../LICENSE).

Maintained by Ockhira. Contributor: Amit Kumar.
