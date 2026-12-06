#!/usr/bin/env python3
"""Create a human-review queue from two redacted GA4 referral exports.

This local-only tool never changes GA4 configuration. Input CSVs must contain
source, sessions, conversions and landing_page columns; no user-level data is
accepted or needed.
"""
import argparse
import csv
import json
from pathlib import Path

REQUIRED = {"source", "sessions", "conversions", "landing_page"}

def norm(value):
    return value.strip().lower().removeprefix("www.").rstrip(".")

def number(value):
    try: return float(value or 0)
    except ValueError: return 0.0

def read_rows(path):
    with open(path, newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames or not REQUIRED.issubset(reader.fieldnames):
            missing = sorted(REQUIRED - set(reader.fieldnames or []))
            raise ValueError("missing required columns: " + ", ".join(missing))
        return {norm(row["source"]): row for row in reader if norm(row["source"])}, reader.fieldnames

def classify(domain, registry):
    for label, domains in registry.items():
        if any(domain == norm(item) or domain.endswith("." + norm(item)) for item in domains):
            return label
    return "unknown"

def audit(current, previous, config):
    current_rows, _ = read_rows(current)
    previous_rows, _ = read_rows(previous)
    minimum = float(config.get("minimum_sessions", 20))
    spike = float(config.get("spike_percent", 50))
    registry = config.get("domain_registry", {})
    configured = {norm(value) for value in config.get("unwanted_referrals", [])}
    findings = []
    for domain, row in current_rows.items():
        sessions = number(row["sessions"])
        if sessions < minimum: continue
        before = previous_rows.get(domain, {})
        old_sessions = number(before.get("sessions", 0))
        delta = None if old_sessions == 0 else round((sessions - old_sessions) / old_sessions * 100, 1)
        label = classify(domain, registry)
        rules = []
        if label in {"owned", "checkout", "authentication"}: rules.append("known journey domain observed as referral")
        if domain in configured: rules.append("configured unwanted referral still observed")
        if delta is not None and delta >= spike: rules.append("material period-over-period referral increase")
        if not rules: continue
        finding = {
            "source": domain, "classification": label, "sessions": int(sessions),
            "previous_sessions": int(old_sessions), "session_delta_percent": "n/a" if delta is None else delta,
            "conversions": number(row["conversions"]), "landing_page": row["landing_page"],
            "trigger": "; ".join(rules),
            "recommended_manual_check": "Test the current journey, cross-domain continuity and consent/redirect behavior; do not change the unwanted-referral list from this output.",
            "limitation": "Aggregate referral rows cannot prove a broken session path or a configuration failure."
        }
        findings.append(finding)
    return sorted(findings, key=lambda item: (-item["sessions"], item["source"]))

def write_outputs(rows, output_dir):
    output_dir.mkdir(parents=True, exist_ok=True)
    fields = list(rows[0]) if rows else ["source", "classification", "sessions", "previous_sessions", "session_delta_percent", "conversions", "landing_page", "trigger", "recommended_manual_check", "limitation"]
    with open(output_dir / "ga4-unwanted-referral-review-queue.csv", "w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields); writer.writeheader(); writer.writerows(rows)
    lines = ["# GA4 unwanted-referral review queue", "", f"Queued findings: {len(rows)}", ""]
    for row in rows: lines.extend([f"## {row['source']}", f"- Trigger: {row['trigger']}", f"- Next check: {row['recommended_manual_check']}", f"- Limitation: {row['limitation']}", ""])
    (output_dir / "ga4-unwanted-referral-review-queue.md").write_text("\n".join(lines), encoding="utf-8")
    (output_dir / "summary.json").write_text(json.dumps({"finding_count": len(rows), "mode": "recommendation-only"}, indent=2) + "\n", encoding="utf-8")

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--current", required=True); parser.add_argument("--previous", required=True)
    parser.add_argument("--config", required=True); parser.add_argument("--output-dir", required=True)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    config = json.loads(Path(args.config).read_text(encoding="utf-8"))
    rows = audit(args.current, args.previous, config)
    if args.dry_run: print(json.dumps({"finding_count": len(rows), "dry_run": True})); return
    write_outputs(rows, Path(args.output_dir)); print(json.dumps({"finding_count": len(rows), "dry_run": False}))

if __name__ == "__main__": main()
