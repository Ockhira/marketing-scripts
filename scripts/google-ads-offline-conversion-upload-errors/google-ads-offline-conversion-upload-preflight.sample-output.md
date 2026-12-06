# Sample Output tab

Generated from `fixtures/upload_sample.csv` with `fixtures/config_sample.json` (run time pinned to 2026-09-19 12:00:00+05:30). Synthetic data only.

| Summary | |
|---|---|
| Rows checked | 14 |
| Rows that will be rejected | 9 (64.3% of the file) |
| Rows with warnings only | 4 |
| Rows with nothing flagged | 1 |
| Earliest identifier expiry | 2026-09-23 |

| Row | Severity | Check | What happens on upload | Offending value | Suggested fix |
|---:|---|---|---|---|---|
| 3 | BLOCKER | `identifier_too_old` | The click is 110.0 days old, past the 90-day window. | `2026-06-01 11:00:00+05:30` | This row cannot be recovered. Shorten the lag between the offline event and the upload. |
| 4 | BLOCKER | `click_too_recent` | The click is 3.0 hours old, below the minimum. | `2026-09-19 09:00:00+05:30` | Hold this row for the next upload rather than dropping it. |
| 5 | BLOCKER | `conversion_before_click` | The conversion time is earlier than the click time. | `2026-09-15 10:00:00+05:30 -> 2026-09-14 10:00:00+05:30` | Check the time zones on both columns; Google suggests verifying the offset before shifting the conversion time. |
| 6 | BLOCKER | `conversion_time_no_offset` | The conversion time carries no time-zone offset, so Google Ads cannot place it on a timeline. | `2026-09-17 11:00:00` | Append the offset, normally the account time zone +05:30. |
| 7 | BLOCKER | `conversion_name_case_mismatch` | The name differs from the account only by case or spacing, which still fails the match. | `qualified lead` | Replace it with "Qualified Lead". |
| 8 | BLOCKER | `email_not_normalised` | The email fails normalisation before hashing because it is not lowercase. | `Rahul.Sharma@Example.COM` | Normalise the address, then hash it; do not upload it in this form. |
| 9 | BLOCKER | `phone_not_e164` | The phone number is not in E.164 form. | `+91 98200 12345` | Rewrite it as +<country code><number> with no spaces, brackets or dashes, then hash it. |
| 10 | BLOCKER | `currency_malformed` | The currency code is not three uppercase letters. | `inr` | Replace it with the uppercase three-letter code. |
| 11 | WARNING | `duplicate_upload_key` | Row 2 has the same click identifier, conversion name and conversion time, so Google Ads will discard one of them. | `SYNTHETIC-CLICK-0001|Qualified Lead|2026-09-18 10:00:00+05:30` | Remove the duplicate, or vary the conversion time if these are genuinely two events. |
| 12 | WARNING | `identifier_expiring_soon` | The click has about 3.9 days left before it can no longer be matched. | `2026-06-25 09:00:00+05:30` | Upload this batch now rather than waiting for the next cycle. |
| 13 | BLOCKER | `missing_identifier` | The row has no click identifier and no user-provided data, so Google Ads cannot attribute it to a click. | `(empty)` | Add the Google Click ID captured at form submission, or the hashed email or phone. |
| 14 | WARNING | `conversion_time_foreign_offset` | The offset differs from the account time zone in Config, so imported counts may not line up with the account’s reporting days. | `-05:00` | Convert to +05:30, or confirm the difference is intended. |
| 15 | WARNING | `duplicate_order_id` | Row 2 carries the same order ID. | `A-1001` | Keep one row per order ID, or correct the join that repeated it. |
| 15 | WARNING | `value_zero` | The conversion value is zero, which contributes nothing to value-based bidding. | `0` | Confirm zero is intended rather than a missing join in the export. |
