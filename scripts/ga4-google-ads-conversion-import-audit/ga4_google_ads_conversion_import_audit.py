#!/usr/bin/env python3
"""Compare aggregate GA4 key-event metadata to Google Ads action metadata.

This is a local, recommendation-only configuration review. It never calls
Google APIs or changes Analytics, Ads, links, conversion actions or bidding.
"""
import argparse, csv, json
from datetime import date, datetime
from pathlib import Path

GA4_FIELDS={"event_name","is_key_event","last_seen"}
ADS_FIELDS={"action_name","source_event","status","primary_for_bidding","created_date","last_conversion_date"}

def read_csv(path, required):
    with open(path,newline="",encoding="utf-8") as f:
        reader=csv.DictReader(f)
        if not reader.fieldnames or not required.issubset(reader.fieldnames): raise ValueError("missing required configuration columns")
        return list(reader)
def yes(value): return value.strip().lower() in {"yes","true","1"}

def audit(ga4_path, ads_path, link_path, config):
    today=datetime.strptime(config["as_of_date"],"%Y-%m-%d").date(); delay=int(config.get("availability_delay_hours",24))
    ga4=read_csv(ga4_path,GA4_FIELDS); ads=read_csv(ads_path,ADS_FIELDS); link=read_csv(link_path,{"link_status"})[0]
    rows=[]; events={r["event_name"]:r for r in ga4}; imports={r["source_event"]:r for r in ads}
    if link["link_status"].lower() != "active": rows.append({"item":"account link","trigger":"GA4-to-Google Ads link is not active","recommended_manual_check":"Confirm the intended account link and permissions in both products.","limitation":"A CSV status cannot establish event eligibility or delivery."})
    for name,event in events.items():
        if yes(event["is_key_event"]) and name not in imports:
            rows.append({"item":name,"trigger":"GA4 key event has no matching Google Ads import","recommended_manual_check":"Confirm whether this key event is intentionally imported; do not create an action from this output.","limitation":"A missing name match may be intentional or use a different action name."})
    for source,action in imports.items():
        event=events.get(source)
        reasons=[]
        if not event or not yes(event["is_key_event"]): reasons.append("conversion action source event is not marked a GA4 key event")
        if action["status"].lower() != "enabled": reasons.append("conversion action is not enabled")
        if not yes(action["primary_for_bidding"]): reasons.append("GA4-imported action remains secondary")
        created=datetime.strptime(action["created_date"],"%Y-%m-%d").date()
        if not action["last_conversion_date"] and (today-created).days*24 > delay: reasons.append("no recorded conversion after allowed availability delay")
        if reasons: rows.append({"item":action["action_name"],"trigger":"; ".join(reasons),"recommended_manual_check":"Review the import, key-event marker, optimization role and elapsed time in the product interfaces; do not change settings from this output.","limitation":"Metadata cannot prove event firing, attribution, eligibility or that an action should be primary."})
    return rows

def write(rows,out):
    out.mkdir(parents=True,exist_ok=True); fields=list(rows[0]) if rows else ["item","trigger","recommended_manual_check","limitation"]
    with open(out/"ga4-google-ads-conversion-import-queue.csv","w",newline="",encoding="utf-8") as f: w=csv.DictWriter(f,fieldnames=fields);w.writeheader();w.writerows(rows)
    (out/"ga4-google-ads-conversion-import-queue.md").write_text("# GA4-to-Google Ads conversion-import queue\n\nQueued findings: %d\n"%len(rows),encoding="utf-8")
    (out/"summary.json").write_text(json.dumps({"finding_count":len(rows),"mode":"recommendation-only"},indent=2)+"\n",encoding="utf-8")
def main():
    p=argparse.ArgumentParser();p.add_argument("--ga4",required=True);p.add_argument("--ads",required=True);p.add_argument("--link",required=True);p.add_argument("--config",required=True);p.add_argument("--output-dir",required=True);p.add_argument("--dry-run",action="store_true");a=p.parse_args()
    rows=audit(a.ga4,a.ads,a.link,json.loads(Path(a.config).read_text()))
    if a.dry_run: print(json.dumps({"finding_count":len(rows),"dry_run":True}));return
    write(rows,Path(a.output_dir));print(json.dumps({"finding_count":len(rows),"dry_run":False}))
if __name__=="__main__":main()
