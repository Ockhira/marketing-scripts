#!/usr/bin/env python3
"""Build a read-only HubSpot source mismatch audit from a local contact export."""

from __future__ import annotations

import argparse
import csv
import json
from collections import Counter
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Sequence


DEFAULT_CONFIG = {
    "minimum_priority_score": 70,
    "max_results": 200,
    "ignore_sources": [],
    "ignore_record_sources": [],
    "ignore_emails": [],
    "weak_entry_urls": ["", "/", "(not set)", "direct", "unknown", "n/a"],
}

FIELD_ALIASES = {
    "contact_id": ["contact id", "record id", "hs_object_id", "object id"],
    "email": ["email", "email address"],
    "createdate": ["create date", "createdate", "created date", "date created"],
    "original_source": ["original traffic source"],
    "original_dd1": ["original traffic source drill-down 1", "original traffic source drill down 1"],
    "original_dd2": ["original traffic source drill-down 2", "original traffic source drill down 2"],
    "latest_source": ["latest traffic source"],
    "latest_dd1": ["latest traffic source drill-down 1", "latest traffic source drill down 1"],
    "latest_dd2": ["latest traffic source drill-down 2", "latest traffic source drill down 2"],
    "record_source": ["record source"],
    "record_source_detail_1": ["record source detail 1"],
    "record_source_detail_2": ["record source detail 2"],
}


@dataclass
class Contact:
    contact_id: str
    email: str
    createdate: str
    original_source: str
    original_dd1: str
    original_dd2: str
    latest_source: str
    latest_dd1: str
    latest_dd2: str
    record_source: str
    record_source_detail_1: str
    record_source_detail_2: str


@dataclass
class Finding:
    priority_score: int
    priority: str
    issue_code: str
    scope: str
    contact_id: str
    email: str
    createdate: str
    record_source: str
    record_source_detail_1: str
    source_value: str
    drill_down_1: str
    drill_down_2: str
    recommendation: str
    reason: str


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Audit HubSpot traffic-source and record-source mismatches from a local CSV export."
    )
    parser.add_argument("--input", required=True, help="Path to a HubSpot contact CSV export.")
    parser.add_argument("--output-dir", required=True, help="Directory for the audit outputs.")
    parser.add_argument("--config", help="Optional JSON config that overrides the defaults.")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Write local reports without any network or account access. This flag is informational.",
    )
    return parser.parse_args()


def normalize_header(value: str) -> str:
    return " ".join(value.strip().lower().replace("_", " ").replace("-", " ").split())


def resolve_headers(fieldnames: Sequence[str]) -> dict[str, str]:
    normalized = {normalize_header(name): name for name in fieldnames}
    resolved: dict[str, str] = {}
    for canonical, aliases in FIELD_ALIASES.items():
        for alias in aliases:
            match = normalized.get(normalize_header(alias))
            if match:
                resolved[canonical] = match
                break
        if canonical not in resolved:
            raise ValueError(f"Missing required column for '{canonical}'.")
    return resolved


def load_config(path: str | None) -> dict:
    config = dict(DEFAULT_CONFIG)
    if not path:
        return config
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    config.update(payload)
    return config


def clean(value: str | None) -> str:
    return (value or "").strip()


def load_contacts(path: str, config: dict) -> list[Contact]:
    ignore_emails = {item.strip().lower() for item in config["ignore_emails"] if item.strip()}
    with Path(path).open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames:
            raise ValueError("Input CSV is missing a header row.")
        headers = resolve_headers(reader.fieldnames)
        contacts: list[Contact] = []
        for row in reader:
            email = clean(row.get(headers["email"]))
            if email.lower() in ignore_emails:
                continue
            contacts.append(
                Contact(
                    contact_id=clean(row.get(headers["contact_id"])),
                    email=email,
                    createdate=clean(row.get(headers["createdate"])),
                    original_source=clean(row.get(headers["original_source"])),
                    original_dd1=clean(row.get(headers["original_dd1"])),
                    original_dd2=clean(row.get(headers["original_dd2"])),
                    latest_source=clean(row.get(headers["latest_source"])),
                    latest_dd1=clean(row.get(headers["latest_dd1"])),
                    latest_dd2=clean(row.get(headers["latest_dd2"])),
                    record_source=clean(row.get(headers["record_source"])),
                    record_source_detail_1=clean(row.get(headers["record_source_detail_1"])),
                    record_source_detail_2=clean(row.get(headers["record_source_detail_2"])),
                )
            )
    return contacts


def classify_priority(score: int) -> str:
    if score >= 85:
        return "high"
    if score >= 70:
        return "medium"
    return "low"


def maybe_add_finding(
    findings: list[Finding],
    *,
    score: int,
    issue_code: str,
    scope: str,
    contact: Contact,
    source_value: str,
    drill_down_1: str,
    drill_down_2: str,
    recommendation: str,
    reason: str,
    config: dict,
) -> None:
    if score < int(config["minimum_priority_score"]):
        return
    findings.append(
        Finding(
            priority_score=score,
            priority=classify_priority(score),
            issue_code=issue_code,
            scope=scope,
            contact_id=contact.contact_id,
            email=contact.email,
            createdate=contact.createdate,
            record_source=contact.record_source,
            record_source_detail_1=contact.record_source_detail_1,
            source_value=source_value,
            drill_down_1=drill_down_1,
            drill_down_2=drill_down_2,
            recommendation=recommendation,
            reason=reason,
        )
    )


def looks_like_forms_handoff(record_source: str) -> bool:
    lowered = record_source.lower()
    return any(token in lowered for token in ("form", "integration", "api", "workflow"))


def is_weak_entry_url(value: str, config: dict) -> bool:
    return value.strip().lower() in {item.strip().lower() for item in config["weak_entry_urls"]}


def evaluate_scope(
    findings: list[Finding],
    *,
    scope: str,
    source_value: str,
    drill_down_1: str,
    drill_down_2: str,
    contact: Contact,
    config: dict,
) -> None:
    if not source_value:
        return
    if source_value.lower() in {item.lower() for item in config["ignore_sources"]}:
        return
    if contact.record_source.lower() in {item.lower() for item in config["ignore_record_sources"]}:
        return

    blank_1 = not drill_down_1
    blank_2 = not drill_down_2

    if blank_1 and blank_2 and source_value not in {"Organic search", "Referrals"}:
        maybe_add_finding(
            findings,
            score=90,
            issue_code="source_without_drilldowns",
            scope=scope,
            contact=contact,
            source_value=source_value,
            drill_down_1=drill_down_1,
            drill_down_2=drill_down_2,
            recommendation="Inspect contact property history for a manual source override or a broken first-touch handoff.",
            reason="HubSpot says traffic-source drill-down fields are set automatically and cleared when the traffic source is manually changed.",
            config=config,
        )

    if source_value in {"Paid search", "Email marketing", "Other campaigns"} and blank_1:
        maybe_add_finding(
            findings,
            score=82,
            issue_code="missing_campaign_context",
            scope=scope,
            contact=contact,
            source_value=source_value,
            drill_down_1=drill_down_1,
            drill_down_2=drill_down_2,
            recommendation="Check the originating tracking URL or email link and confirm that utm_campaign is present and canonical.",
            reason=f"{source_value} should carry campaign context in Traffic Source Drill-Down 1.",
            config=config,
        )

    if source_value in {"Paid social", "Organic social"}:
        if blank_1:
            maybe_add_finding(
                findings,
                score=78,
                issue_code="social_source_missing_network",
                scope=scope,
                contact=contact,
                source_value=source_value,
                drill_down_1=drill_down_1,
                drill_down_2=drill_down_2,
                recommendation="Review the social link builder or ad destination URL and confirm the network-specific source is reaching HubSpot.",
                reason=f"{source_value} should identify the social platform in Traffic Source Drill-Down 1.",
                config=config,
            )
        if blank_2:
            maybe_add_finding(
                findings,
                score=74,
                issue_code="social_source_missing_campaign",
                scope=scope,
                contact=contact,
                source_value=source_value,
                drill_down_1=drill_down_1,
                drill_down_2=drill_down_2,
                recommendation="Review campaign URL parameters and confirm that utm_campaign is appended before the social click reaches the landing page.",
                reason=f"{source_value} should carry campaign context in Traffic Source Drill-Down 2 when campaign tagging is intact.",
                config=config,
            )

    if source_value == "Direct traffic" and is_weak_entry_url(drill_down_1, config):
        maybe_add_finding(
            findings,
            score=84,
            issue_code="direct_without_entry_url",
            scope=scope,
            contact=contact,
            source_value=source_value,
            drill_down_1=drill_down_1,
            drill_down_2=drill_down_2,
            recommendation="Validate the first tracked page, redirects, consent timing, and HubSpot tracking code installation before the conversion step.",
            reason="HubSpot documents Direct traffic with the entrance URL in Drill-Down 1, so an empty value weakens the first-touch trail.",
            config=config,
        )

    if source_value == "AI Referrals" and blank_1:
        maybe_add_finding(
            findings,
            score=72,
            issue_code="ai_referral_missing_platform",
            scope=scope,
            contact=contact,
            source_value=source_value,
            drill_down_1=drill_down_1,
            drill_down_2=drill_down_2,
            recommendation="Confirm the landing session still carries the AI referrer domain through any redirect or consent gate.",
            reason="HubSpot expects the AI platform domain, such as chatgpt.com or claude.ai, in Traffic Source Drill-Down 1.",
            config=config,
        )

    if source_value == "Direct traffic" and looks_like_forms_handoff(contact.record_source) and is_weak_entry_url(drill_down_1, config):
        maybe_add_finding(
            findings,
            score=88,
            issue_code="possible_form_handoff_gap",
            scope=scope,
            contact=contact,
            source_value=source_value,
            drill_down_1=drill_down_1,
            drill_down_2=drill_down_2,
            recommendation="Inspect any iframe, multi-step form, custom event, API submit, or integration handoff that fires before HubSpot sees the first tagged page.",
            reason="Current community cases show HubSpot relabeling to Direct traffic when the first cookie-bearing step loses the original UTM context.",
            config=config,
        )


def build_findings(contacts: Sequence[Contact], config: dict) -> list[Finding]:
    findings: list[Finding] = []
    for contact in contacts:
        evaluate_scope(
            findings,
            scope="original",
            source_value=contact.original_source,
            drill_down_1=contact.original_dd1,
            drill_down_2=contact.original_dd2,
            contact=contact,
            config=config,
        )
        evaluate_scope(
            findings,
            scope="latest",
            source_value=contact.latest_source,
            drill_down_1=contact.latest_dd1,
            drill_down_2=contact.latest_dd2,
            contact=contact,
            config=config,
        )
    findings.sort(
        key=lambda item: (item.priority_score, item.scope == "original", item.email),
        reverse=True,
    )
    return findings[: int(config["max_results"])]


def write_csv(path: Path, findings: Sequence[Finding]) -> None:
    fieldnames = list(asdict(findings[0]).keys()) if findings else list(Finding.__annotations__.keys())
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for finding in findings:
            writer.writerow(asdict(finding))


def summarize(findings: Sequence[Finding], total_contacts: int, dry_run: bool) -> dict:
    by_issue = Counter(item.issue_code for item in findings)
    by_scope = Counter(item.scope for item in findings)
    by_priority = Counter(item.priority for item in findings)
    unique_contacts = len({item.contact_id or item.email for item in findings})
    return {
        "dry_run": dry_run,
        "contacts_reviewed": total_contacts,
        "findings": len(findings),
        "contacts_flagged": unique_contacts,
        "findings_by_issue": dict(by_issue),
        "findings_by_scope": dict(by_scope),
        "findings_by_priority": dict(by_priority),
    }


def write_summary_markdown(path: Path, findings: Sequence[Finding], summary: dict) -> None:
    lines = [
        "# HubSpot Source Mismatch Audit",
        "",
        f"Dry run: {'yes' if summary['dry_run'] else 'no'}",
        f"Contacts reviewed: {summary['contacts_reviewed']}",
        f"Contacts flagged: {summary['contacts_flagged']}",
        f"Findings generated: {summary['findings']}",
        "",
        "## Findings by issue",
        "",
    ]
    if summary["findings_by_issue"]:
        for issue_code, count in sorted(summary["findings_by_issue"].items(), key=lambda item: item[1], reverse=True):
            lines.append(f"- `{issue_code}`: {count}")
    else:
        lines.append("- No findings.")

    lines.extend(
        [
            "",
            "## Top queue",
            "",
            "| Priority | Scope | Email | Source | Issue | Recommendation |",
            "|---|---|---|---|---|---|",
        ]
    )
    if findings:
        for finding in findings[:15]:
            lines.append(
                f"| {finding.priority} | {finding.scope} | {finding.email or finding.contact_id} | "
                f"{finding.source_value} | {finding.issue_code} | {finding.recommendation} |"
            )
    else:
        lines.append("| none | none | none | none | none | No issues detected in the exported sample. |")

    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    args = parse_args()
    config = load_config(args.config)
    contacts = load_contacts(args.input, config)
    findings = build_findings(contacts, config)

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    csv_path = output_dir / "source-mismatch-audit.csv"
    md_path = output_dir / "source-mismatch-audit.md"
    json_path = output_dir / "summary.json"

    write_csv(csv_path, findings)
    summary = summarize(findings, len(contacts), args.dry_run)
    write_summary_markdown(md_path, findings, summary)
    json_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
