# Safe sample configuration

The script reads two locally saved Brevo campaign-report CSV files exported by recipient domain.

```bash
python3 brevo_domain_deliverability_alert.py fixtures/previous.csv fixtures/current.csv \
  --min-sent 100 \
  --delivery-drop-pp 3 \
  --soft-bounce-rise-pp 2 \
  --hard-bounce-rise-pp 1 \
  --output domain_review_queue.csv
```

Use `--dry-run` to print counts without writing a queue. Thresholds are starting assumptions, not universal deliverability benchmarks. The script makes no API calls, sends no email, and changes no contacts.
