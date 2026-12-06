#!/usr/bin/env python3
"""Build a read-only Klaviyo UTM drift audit from local link exports."""

from __future__ import annotations

import argparse
import csv
import json
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence
from urllib.parse import parse_qs, urlsplit


DEFAULT_CONFIG = {
    "columns": {
        "message_id": ["message_id", "Message ID", "Message Id"],
        "message_name": ["message_name", "Message name", "Message Name"],
        "message_kind": ["message_kind", "Message kind", "Message Kind", "Kind"],
        "channel": ["channel", "Channel"],
        "link_name": ["link_name", "Link name", "Link Name"],
        "destination_url": ["destination_url", "Destination URL", "URL", "Link URL"],
        "content_origin": ["content_origin", "Content origin", "Content Origin", "Block type"],
        "notes": ["notes", "Notes", "Comment", "Comments"],
    },
    "required_params": ["utm_source", "utm_medium", "utm_campaign"],
    "expected_medium_by_channel": {
        "email": "email",
        "sms": "sms",
        "push": "push",
    },
    "legacy_medium_values": {
        "email": ["campaign", "flow"],
        "sms": ["campaign", "flow"],
        "push": ["campaign", "flow"],
    },
    "manual_review_origins": ["product_block", "data_feed"],
    "custom_schemes_by_channel": {
        "push": ["myapp"],
    },
    "high_priority_score": 80,
    "medium_priority_score": 60,
}


EMAIL_CHANNEL_VALUES = {"email", "e-mail", "e_mail", "e mail"}
SMS_CHANNEL_VALUES = {"sms"}


@dataclass(frozen=True)
class LinkRow:
    message_id: str
    message_name: str
    message_kind: str
    channel: str
    link_name: str
    destination_url: str
    content_origin: str
    notes: str
    source_file: str
    row_number: int


@dataclass(frozen=True)
class Finding:
    priority: str
    score: int
    issue_type: str
    message_key: str
    message_id: str
    message_name: str
    message_kind: str
    channel: str
    link_name: str
    content_origin: str
    destination_url: str
    reason: str
    recommended_review: str
    source_file: str
    row_number: int
    notes: str


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Read local Klaviyo message-link exports and build a review queue for "
            "legacy mediums, missing UTMs, broken schemes, and message-level drift."
        )
    )
    parser.add_argument(
        "--links-csv",
        dest="links_csv",
        action="append",
        required=True,
        type=Path,
        help="Path to a CSV file with message links. Repeat for multiple exports.",
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=Path("config.example.json"),
        help="Path to a JSON config file.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        required=True,
        help="Directory for the generated CSV, JSON, and Markdown reports.",
    )
    parser.add_argument(
        "--as-of-date",
        type=str,
        default=date.today().isoformat(),
        help="Verification date for the run in YYYY-MM-DD format.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print a queue summary after writing the outputs.",
    )
    return parser.parse_args(argv)


def deep_merge(base: Dict, override: Dict) -> Dict:
    merged = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = deep_merge(merged[key], value)
        else:
            merged[key] = value
    return merged


def load_config(path: Path) -> Dict:
    if not path.exists():
        return DEFAULT_CONFIG
    with path.open(encoding="utf-8") as handle:
        user_config = json.load(handle)
    return deep_merge(DEFAULT_CONFIG, user_config)


def normalize(text: str) -> str:
    return text.strip().lower()


def first_value(record: Dict[str, str], aliases: Iterable[str]) -> str:
    for alias in aliases:
        if alias in record:
            return record.get(alias, "").strip()
    return ""


def load_rows(paths: Sequence[Path], config: Dict) -> List[LinkRow]:
    rows: List[LinkRow] = []
    columns = config["columns"]
    for path in paths:
        with path.open(encoding="utf-8", newline="") as handle:
            reader = csv.DictReader(handle)
            for idx, record in enumerate(reader, start=2):
                rows.append(
                    LinkRow(
                        message_id=first_value(record, columns["message_id"]),
                        message_name=first_value(record, columns["message_name"]),
                        message_kind=normalize(first_value(record, columns["message_kind"])),
                        channel=normalize(first_value(record, columns["channel"])),
                        link_name=first_value(record, columns["link_name"]),
                        destination_url=first_value(record, columns["destination_url"]),
                        content_origin=normalize(first_value(record, columns["content_origin"])),
                        notes=first_value(record, columns["notes"]),
                        source_file=path.name,
                        row_number=idx,
                    )
                )
    return rows


def message_key(row: LinkRow) -> str:
    if row.message_id:
        return row.message_id
    return f"{row.message_kind}:{row.message_name}"


def priority_for(score: int, config: Dict) -> str:
    if score >= config["high_priority_score"]:
        return "high"
    if score >= config["medium_priority_score"]:
        return "medium"
    return "low"


def add_finding(
    findings: List[Finding],
    row: LinkRow,
    config: Dict,
    score: int,
    issue_type: str,
    reason: str,
    recommended_review: str,
) -> None:
    findings.append(
        Finding(
            priority=priority_for(score, config),
            score=score,
            issue_type=issue_type,
            message_key=message_key(row),
            message_id=row.message_id,
            message_name=row.message_name,
            message_kind=row.message_kind,
            channel=row.channel,
            link_name=row.link_name,
            content_origin=row.content_origin,
            destination_url=row.destination_url,
            reason=reason,
            recommended_review=recommended_review,
            source_file=row.source_file,
            row_number=row.row_number,
            notes=row.notes,
        )
    )


def channel_matches_ga4(channel: str, source: str, medium: str) -> bool:
    source_value = normalize(source)
    medium_value = normalize(medium)
    if channel == "email":
        return source_value in EMAIL_CHANNEL_VALUES or medium_value in EMAIL_CHANNEL_VALUES
    if channel == "sms":
        return source_value in SMS_CHANNEL_VALUES or medium_value in SMS_CHANNEL_VALUES
    if channel == "push":
        return (
            source_value == "firebase"
            or medium_value.endswith("push")
            or "mobile" in medium_value
            or "notification" in medium_value
        )
    return True


def is_manual_review_origin(origin: str, config: Dict) -> bool:
    return origin in set(config["manual_review_origins"])


def audit_rows(rows: Sequence[LinkRow], config: Dict, as_of_date: str) -> Dict:
    findings: List[Finding] = []
    by_message: Dict[str, List[Dict[str, object]]] = defaultdict(list)
    required_params = config["required_params"]
    custom_schemes = {
        channel: {normalize(item) for item in schemes}
        for channel, schemes in config["custom_schemes_by_channel"].items()
    }

    for row in rows:
        if not row.destination_url:
            add_finding(
                findings,
                row,
                config,
                94,
                "missing_destination_url",
                "The row has no destination URL, so the link cannot be audited.",
                "Export the message preview again and verify that the link inventory includes final destination URLs.",
            )
            continue

        parsed = urlsplit(row.destination_url)
        scheme = normalize(parsed.scheme)
        params = parse_qs(parsed.query, keep_blank_values=True)
        source = params.get("utm_source", [""])[0]
        medium = params.get("utm_medium", [""])[0]
        campaign = params.get("utm_campaign", [""])[0]

        by_message[message_key(row)].append(
            {
                "row": row,
                "scheme": scheme,
                "params": params,
                "source": source,
                "medium": medium,
                "campaign": campaign,
            }
        )

        if row.channel in {"email", "sms", "whatsapp"} and scheme not in {"http", "https"}:
            add_finding(
                findings,
                row,
                config,
                96,
                "unsupported_scheme_for_tracking",
                (
                    f"Klaviyo's January 14, 2026 tracking documentation says {row.channel} links must use "
                    "http:// or https:// to be tracked."
                ),
                "Fix the URL format in the message before send. Trackable links should start with http:// or https://.",
            )
            continue

        if row.channel == "push":
            allowed = custom_schemes.get("push", set())
            if scheme and scheme not in {"http", "https"} and scheme not in allowed:
                add_finding(
                    findings,
                    row,
                    config,
                    82,
                    "unrecognized_push_scheme",
                    "The mobile push link uses a custom scheme that is not listed in the local config.",
                    "Review the push deep-link scheme and add it to the config only if the app supports it safely.",
                )

        duplicate_params = [
            key
            for key in required_params
            if key in params and len([item for item in params[key] if item != ""]) > 1
        ]
        if duplicate_params:
            add_finding(
                findings,
                row,
                config,
                91,
                "duplicate_tracking_parameter",
                f"The link contains repeated required tracking parameters: {', '.join(sorted(duplicate_params))}.",
                "Remove the duplicate UTM layer so the destination carries one unambiguous source, medium, and campaign.",
            )

        missing = []
        for param in required_params:
            values = params.get(param, [])
            if not any(value.strip() for value in values):
                missing.append(param)

        if missing:
            if is_manual_review_origin(row.content_origin, config):
                add_finding(
                    findings,
                    row,
                    config,
                    68,
                    "manual_review_for_product_or_feed_block",
                    (
                        "The link is missing required UTM parameters, but Klaviyo's January 14, 2026 UTM guide says "
                        "dynamic UTM parameters do not apply to product blocks or data feeds."
                    ),
                    "Review this block manually and decide whether the missing UTM values should be added as static parameters.",
                )
            else:
                add_finding(
                    findings,
                    row,
                    config,
                    90,
                    "missing_required_tracking_parameter",
                    f"The link is missing required tracking parameters: {', '.join(missing)}.",
                    "Turn on UTM tracking for the message or fix the custom parameter set before the next send.",
                )

        legacy_values = set(config["legacy_medium_values"].get(row.channel, []))
        if normalize(medium) in legacy_values:
            add_finding(
                findings,
                row,
                config,
                92,
                "legacy_medium_value",
                (
                    "The link still uses a legacy UTM medium value. Klaviyo changed the default medium on June 2, 2025, "
                    "and older saved settings can keep the old value."
                ),
                "Compare the message-level UTM settings with the account defaults and switch the medium to the current channel value if the reporting standard expects it.",
            )

        if row.channel in {"email", "sms", "push"} and medium:
            if not channel_matches_ga4(row.channel, source, medium):
                expected = config["expected_medium_by_channel"].get(row.channel, "")
                add_finding(
                    findings,
                    row,
                    config,
                    84,
                    "nonstandard_medium_for_channel",
                    (
                        "The UTM medium does not match GA4's current default channel rules for this channel, so the visit can "
                        "fall outside the expected reporting bucket."
                    ),
                    f"Review the message's custom tracking parameters and change the medium to the expected channel value ({expected}) if that matches your reporting standard.",
                )

    for grouped_rows in by_message.values():
        normalized_mediums = sorted(
            {
                normalize(str(item["medium"]))
                for item in grouped_rows
                if normalize(str(item["medium"])) and not is_manual_review_origin(item["row"].content_origin, config)
            }
        )
        if len(normalized_mediums) > 1:
            first = grouped_rows[0]["row"]
            add_finding(
                findings,
                first,
                config,
                76,
                "mixed_mediums_within_message",
                (
                    "One message carries more than one UTM medium across its standard links, which usually means a drift "
                    "between global defaults and message-level custom parameters."
                ),
                "Open the message settings in Klaviyo and compare each custom parameter set against the account defaults before the next send.",
            )

    findings.sort(key=lambda item: (-item.score, item.message_name.lower(), item.row_number, item.issue_type))
    issue_counts = Counter(item.issue_type for item in findings)
    priority_counts = Counter(item.priority for item in findings)

    return {
        "generated_at": datetime.utcnow().isoformat(timespec="seconds") + "Z",
        "as_of_date": as_of_date,
        "rows_scanned": len(rows),
        "messages_scanned": len({message_key(row) for row in rows}),
        "findings": findings,
        "issue_counts": dict(issue_counts),
        "priority_counts": dict(priority_counts),
    }


def write_csv(path: Path, findings: Sequence[Finding]) -> None:
    fieldnames = list(asdict(findings[0]).keys()) if findings else list(asdict(_empty_finding()).keys())
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for finding in findings:
            writer.writerow(asdict(finding))


def write_json(path: Path, report: Dict) -> None:
    payload = dict(report)
    payload["findings"] = [asdict(item) for item in report["findings"]]
    with path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2)
        handle.write("\n")


def _empty_finding() -> Finding:
    return Finding(
        priority="low",
        score=0,
        issue_type="",
        message_key="",
        message_id="",
        message_name="",
        message_kind="",
        channel="",
        link_name="",
        content_origin="",
        destination_url="",
        reason="",
        recommended_review="",
        source_file="",
        row_number=0,
        notes="",
    )


def write_markdown(path: Path, report: Dict, inputs: Sequence[Path]) -> None:
    findings = report["findings"]
    lines = [
        "# Klaviyo UTM Drift Audit",
        "",
        f"Generated: {report['generated_at']}",
        f"As of date: {report['as_of_date']}",
        "",
        "## Inputs",
        "",
    ]
    for item in inputs:
        lines.append(f"- `{item.name}`")

    lines.extend(
        [
            "",
            "## Summary",
            "",
            f"- Rows scanned: {report['rows_scanned']}",
            f"- Messages scanned: {report['messages_scanned']}",
            f"- Findings: {len(findings)}",
            f"- High priority: {report['priority_counts'].get('high', 0)}",
            f"- Medium priority: {report['priority_counts'].get('medium', 0)}",
            f"- Low priority: {report['priority_counts'].get('low', 0)}",
            "",
            "## Top Queue",
            "",
            "| Priority | Score | Message | Channel | Issue | Why it matters |",
            "|---|---:|---|---|---|---|",
        ]
    )

    for finding in findings[:10]:
        lines.append(
            "| {priority} | {score} | {message} | {channel} | {issue} | {reason} |".format(
                priority=finding.priority,
                score=finding.score,
                message=finding.message_name or finding.message_key,
                channel=finding.channel or "unknown",
                issue=finding.issue_type,
                reason=finding.reason.replace("|", "/"),
            )
        )

    lines.extend(
        [
            "",
            "## Issue Counts",
            "",
            "| Issue | Count |",
            "|---|---:|",
        ]
    )
    for issue, count in sorted(report["issue_counts"].items()):
        lines.append(f"| {issue} | {count} |")

    lines.extend(
        [
            "",
            "## Notes",
            "",
            "- This queue is read-only. It audits local exports only.",
            "- A medium mismatch is a review signal, not proof that live attribution is broken.",
            "- Product-block and data-feed rows stay separate because Klaviyo's dynamic UTM rules do not apply there.",
            "",
        ]
    )

    path.write_text("\n".join(lines), encoding="utf-8")


def print_summary(report: Dict) -> None:
    findings = report["findings"]
    print(
        f"Scanned {report['rows_scanned']} rows across {report['messages_scanned']} messages "
        f"and surfaced {len(findings)} findings."
    )
    for finding in findings[:5]:
        print(
            f"[{finding.priority}] {finding.message_name or finding.message_key}: "
            f"{finding.issue_type} ({finding.score})"
        )


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    config = load_config(args.config)
    rows = load_rows(args.links_csv, config)
    report = audit_rows(rows, config, args.as_of_date)

    args.output_dir.mkdir(parents=True, exist_ok=True)
    csv_path = args.output_dir / "klaviyo_utm_drift_audit.csv"
    json_path = args.output_dir / "klaviyo_utm_drift_audit.json"
    md_path = args.output_dir / "klaviyo_utm_drift_audit.md"

    write_csv(csv_path, report["findings"])
    write_json(json_path, report)
    write_markdown(md_path, report, args.links_csv)

    if args.dry_run:
        print_summary(report)
        print(f"Wrote: {csv_path.name}, {json_path.name}, {md_path.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
