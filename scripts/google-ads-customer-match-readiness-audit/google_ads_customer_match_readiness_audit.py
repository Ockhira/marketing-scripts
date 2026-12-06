#!/usr/bin/env python3
"""Generate a recommendation-only Customer Match metadata review queue.

It accepts only list-status metadata, refresh metadata and campaign usage. It
explicitly rejects any customer identifiers by requiring a bounded schema.
"""
import argparse, csv, json
from datetime import date, datetime
from pathlib import Path

LIST_FIELDS = {"list_name", "status", "active_members", "recently_updated_members", "last_refresh", "processing_started", "match_rate", "diagnostic"}
USAGE_FIELDS = {"list_name", "intended_use", "attached"}

def read_csv(path, required):
    with open(path, newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames or not required.issubset(reader.fieldnames): raise ValueError("missing required metadata columns")
        return list(reader)

def days_since(value, today):
    return (today - datetime.strptime(value, "%Y-%m-%d").date()).days

def audit(lists_path, usage_path, config):
    today = datetime.strptime(config["as_of_date"], "%Y-%m-%d").date()
    lists = read_csv(lists_path, LIST_FIELDS); usage = {r["list_name"]: r for r in read_csv(usage_path, USAGE_FIELDS)}
    rows = []
    for item in lists:
        name = item["list_name"]; reasons = []
        active = int(item["active_members"] or 0); recent = int(item["recently_updated_members"] or 0)
        refresh_age = days_since(item["last_refresh"], today)
        if refresh_age >= config.get("max_membership_days", 540): reasons.append("refresh age exceeds 540-day membership window")
        elif refresh_age >= config.get("refresh_warning_days", 500): reasons.append("refresh age is approaching 540-day membership window")
        if recent < 100: reasons.append("fewer than 100 members added or updated in the membership window")
        if item["status"].lower() == "processing":
            age = (datetime.combine(today, datetime.min.time()) - datetime.fromisoformat(item["processing_started"])).total_seconds() / 3600
            if age > 48: reasons.append("processing exceeds documented 48-hour window")
        if item["status"].lower() in {"error", "not eligible", "too small"}: reasons.append("list status needs manual review")
        if "format" in item["diagnostic"].lower(): reasons.append("upload diagnostic reports formatting issue")
        used = usage.get(name)
        if used and used["intended_use"].lower() == "lifecycle goal" and active < 100: reasons.append("fewer than 100 active members for lifecycle-goal use")
        if used and used["attached"].lower() != "yes": reasons.append("intended use has no recorded list attachment")
        if reasons:
            rows.append({"list_name": name, "status": item["status"], "active_members": active, "recently_updated_members": recent, "refresh_age_days": refresh_age, "trigger": "; ".join(reasons), "recommended_manual_check": "Review list metadata, source refresh schedule, formatting diagnostics and intended targeting. Do not upload or modify the list from this output.", "limitation": "List metadata cannot prove match quality, serving eligibility or campaign delivery."})
    return rows

def write(rows, output):
    output.mkdir(parents=True, exist_ok=True); fields = list(rows[0]) if rows else ["list_name","status","active_members","recently_updated_members","refresh_age_days","trigger","recommended_manual_check","limitation"]
    with open(output / "customer-match-readiness-queue.csv", "w", newline="", encoding="utf-8") as f: w=csv.DictWriter(f,fieldnames=fields);w.writeheader();w.writerows(rows)
    (output / "customer-match-readiness-queue.md").write_text("# Customer Match readiness queue\n\nQueued findings: %d\n" % len(rows), encoding="utf-8")
    (output / "summary.json").write_text(json.dumps({"finding_count":len(rows),"customer_data_processed":False},indent=2)+"\n",encoding="utf-8")

def main():
    p=argparse.ArgumentParser();p.add_argument("--lists",required=True);p.add_argument("--usage",required=True);p.add_argument("--config",required=True);p.add_argument("--output-dir",required=True);p.add_argument("--dry-run",action="store_true");a=p.parse_args()
    rows=audit(a.lists,a.usage,json.loads(Path(a.config).read_text()))
    if a.dry_run: print(json.dumps({"finding_count":len(rows),"dry_run":True}));return
    write(rows,Path(a.output_dir));print(json.dumps({"finding_count":len(rows),"dry_run":False}))
if __name__=="__main__": main()
