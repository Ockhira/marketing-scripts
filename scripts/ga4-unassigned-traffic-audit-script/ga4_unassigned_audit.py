#!/usr/bin/env python3

from __future__ import annotations

import argparse
import csv
import json
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from statistics import mean
from typing import Any


@dataclass
class Config:
    date_column: str
    source_medium_column: str
    channel_group_column: str
    sessions_column: str
    key_events_column: str | None
    lookback_days: int
    warning_share_threshold: float
    alert_share_threshold: float
    spike_multiplier: float
    expected_mapped_mediums: set[str]


@dataclass
class QueueIssue:
    severity: str
    issue_type: str
    issue_date: str
    source_medium: str
    channel_group: str
    sessions: int
    session_share: float
    likely_cause: str
    suggested_check: str

    def as_row(self) -> dict[str, Any]:
        return {
            "severity": self.severity,
            "issue_type": self.issue_type,
            "date": self.issue_date,
            "source_medium": self.source_medium,
            "channel_group": self.channel_group,
            "sessions": self.sessions,
            "session_share": round(self.session_share, 4),
            "likely_cause": self.likely_cause,
            "suggested_check": self.suggested_check,
        }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Audit a GA4 traffic acquisition CSV export for elevated "
            "(not set) and Unassigned traffic."
        )
    )
    parser.add_argument("--input", required=True, help="Path to the GA4 CSV export.")
    parser.add_argument("--config", required=True, help="Path to the JSON config.")
    parser.add_argument(
        "--output-dir",
        required=True,
        help="Directory where the queue, summary, and markdown report will be written.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Annotate the outputs as a safe local dry run.",
    )
    return parser.parse_args()


def load_config(path: Path) -> Config:
    raw = json.loads(path.read_text())
    return Config(
        date_column=raw["date_column"],
        source_medium_column=raw["source_medium_column"],
        channel_group_column=raw["channel_group_column"],
        sessions_column=raw["sessions_column"],
        key_events_column=raw.get("key_events_column"),
        lookback_days=int(raw.get("lookback_days", 14)),
        warning_share_threshold=float(raw.get("warning_share_threshold", 0.02)),
        alert_share_threshold=float(raw.get("alert_share_threshold", 0.05)),
        spike_multiplier=float(raw.get("spike_multiplier", 1.5)),
        expected_mapped_mediums={
            normalize_medium(value) for value in raw.get("expected_mapped_mediums", [])
        },
    )


def parse_date(value: str) -> date:
    value = value.strip()
    for fmt in ("%Y-%m-%d", "%Y%m%d", "%m/%d/%Y"):
        try:
            return datetime.strptime(value, fmt).date()
        except ValueError:
            continue
    raise ValueError(f"Unsupported date format: {value}")


def normalize_text(value: str) -> str:
    return " ".join(value.strip().split()).lower()


def normalize_medium(value: str) -> str:
    return normalize_text(value).replace(" ", "_")


def parse_source_medium(value: str) -> tuple[str, str]:
    cleaned = value.strip()
    if not cleaned:
        return "", ""
    if "/" in cleaned:
        source, medium = cleaned.split("/", 1)
        return source.strip(), medium.strip()
    return cleaned, ""


def read_rows(path: Path, config: Config) -> list[dict[str, Any]]:
    with path.open(newline="") as handle:
        reader = csv.DictReader(handle)
        rows: list[dict[str, Any]] = []
        for row in reader:
            sessions = int(float(row[config.sessions_column]))
            key_events = 0
            if config.key_events_column and row.get(config.key_events_column):
                key_events = int(float(row[config.key_events_column]))
            rows.append(
                {
                    "date": parse_date(row[config.date_column]),
                    "source_medium": row[config.source_medium_column].strip(),
                    "channel_group": row[config.channel_group_column].strip(),
                    "sessions": sessions,
                    "key_events": key_events,
                }
            )
    if not rows:
        raise ValueError("Input CSV did not contain any data rows.")
    return rows


def compute_summary(rows: list[dict[str, Any]], config: Config) -> dict[str, Any]:
    totals_by_date: dict[date, int] = defaultdict(int)
    not_set_by_date: dict[date, int] = defaultdict(int)
    unassigned_by_date: dict[date, int] = defaultdict(int)
    per_date_rows: dict[date, list[dict[str, Any]]] = defaultdict(list)

    for row in rows:
        row_date = row["date"]
        totals_by_date[row_date] += row["sessions"]
        per_date_rows[row_date].append(row)
        if normalize_text(row["source_medium"]) == "(not set)":
            not_set_by_date[row_date] += row["sessions"]
        if normalize_text(row["channel_group"]) == "unassigned":
            unassigned_by_date[row_date] += row["sessions"]

    available_dates = sorted(totals_by_date)
    latest_date = available_dates[-1]
    lookback_dates = available_dates[-config.lookback_days :]
    previous_dates = [value for value in lookback_dates if value != latest_date]

    latest_total_sessions = totals_by_date[latest_date]
    latest_not_set_sessions = not_set_by_date[latest_date]
    latest_unassigned_sessions = unassigned_by_date[latest_date]
    latest_not_set_share = safe_divide(latest_not_set_sessions, latest_total_sessions)
    latest_unassigned_share = safe_divide(
        latest_unassigned_sessions, latest_total_sessions
    )

    previous_not_set_shares = [
        safe_divide(not_set_by_date[value], totals_by_date[value]) for value in previous_dates
    ]
    previous_unassigned_shares = [
        safe_divide(unassigned_by_date[value], totals_by_date[value])
        for value in previous_dates
    ]

    queue_issues = build_queue(
        latest_date=latest_date,
        latest_rows=per_date_rows[latest_date],
        latest_total_sessions=latest_total_sessions,
        latest_not_set_share=latest_not_set_share,
        latest_unassigned_share=latest_unassigned_share,
        previous_not_set_shares=previous_not_set_shares,
        previous_unassigned_shares=previous_unassigned_shares,
        config=config,
    )

    summary = {
        "latest_date": latest_date.isoformat(),
        "latest_total_sessions": latest_total_sessions,
        "latest_not_set_sessions": latest_not_set_sessions,
        "latest_unassigned_sessions": latest_unassigned_sessions,
        "latest_not_set_share": round(latest_not_set_share, 4),
        "latest_unassigned_share": round(latest_unassigned_share, 4),
        "baseline_not_set_share": round(mean(previous_not_set_shares), 4)
        if previous_not_set_shares
        else 0.0,
        "baseline_unassigned_share": round(mean(previous_unassigned_shares), 4)
        if previous_unassigned_shares
        else 0.0,
        "queue_issue_count": len(queue_issues),
        "queue_issues": [issue.as_row() for issue in queue_issues],
    }
    return summary


def safe_divide(numerator: int, denominator: int) -> float:
    if denominator == 0:
        return 0.0
    return numerator / denominator


def pick_severity(share: float, config: Config) -> str:
    if share >= config.alert_share_threshold:
        return "alert"
    return "warning"


def build_queue(
    latest_date: date,
    latest_rows: list[dict[str, Any]],
    latest_total_sessions: int,
    latest_not_set_share: float,
    latest_unassigned_share: float,
    previous_not_set_shares: list[float],
    previous_unassigned_shares: list[float],
    config: Config,
) -> list[QueueIssue]:
    issues: list[QueueIssue] = []
    issue_date = latest_date.isoformat()

    if latest_not_set_share >= config.warning_share_threshold:
        not_set_baseline = mean(previous_not_set_shares) if previous_not_set_shares else 0.0
        issue_type = "not_set_share_spike" if is_spike(latest_not_set_share, not_set_baseline, config) else "not_set_share_high"
        issues.append(
            QueueIssue(
                severity=pick_severity(latest_not_set_share, config),
                issue_type=issue_type,
                issue_date=issue_date,
                source_medium="(not set)",
                channel_group="Unassigned or mixed",
                sessions=sum(
                    row["sessions"]
                    for row in latest_rows
                    if normalize_text(row["source_medium"]) == "(not set)"
                ),
                session_share=latest_not_set_share,
                likely_cause=(
                    "Missing session_start context, tag ordering problems, or consent updates "
                    "that split the session before traffic-source details stick."
                ),
                suggested_check=(
                    "Check tag initialization order, consent update logic, and whether the "
                    "first collected event includes session context."
                ),
            )
        )

    if latest_unassigned_share >= config.warning_share_threshold:
        unassigned_baseline = (
            mean(previous_unassigned_shares) if previous_unassigned_shares else 0.0
        )
        issue_type = (
            "unassigned_share_spike"
            if is_spike(latest_unassigned_share, unassigned_baseline, config)
            else "unassigned_share_high"
        )
        issues.append(
            QueueIssue(
                severity=pick_severity(latest_unassigned_share, config),
                issue_type=issue_type,
                issue_date=issue_date,
                source_medium="multiple",
                channel_group="Unassigned",
                sessions=sum(
                    row["sessions"]
                    for row in latest_rows
                    if normalize_text(row["channel_group"]) == "unassigned"
                ),
                session_share=latest_unassigned_share,
                likely_cause=(
                    "The default channel rules could not map part of the latest traffic mix."
                ),
                suggested_check=(
                    "Review new source and medium values, recent campaign launches, and any "
                    "changes to UTM naming."
                ),
            )
        )

    for row in latest_rows:
        if normalize_text(row["channel_group"]) != "unassigned":
            continue
        source, medium = parse_source_medium(row["source_medium"])
        medium_key = normalize_medium(medium)
        if not medium_key or medium_key in {"(not_set)", "(not set)"}:
            continue
        if medium_key in config.expected_mapped_mediums:
            continue
        issues.append(
            QueueIssue(
                severity="warning",
                issue_type="custom_medium_unassigned",
                issue_date=issue_date,
                source_medium=row["source_medium"],
                channel_group=row["channel_group"],
                sessions=row["sessions"],
                session_share=safe_divide(row["sessions"], latest_total_sessions),
                likely_cause=(
                    f"The medium '{medium}' is not in the expected mapped list, so GA4 may "
                    "be treating it as a user-defined value without a default channel match."
                ),
                suggested_check=(
                    "Align the launch sheet, URL builder, and naming rules before the next "
                    "campaign batch goes live."
                ),
            )
        )
        if not source:
            continue
    issues.sort(key=lambda issue: (issue.severity != "alert", -issue.sessions, issue.issue_type))
    return issues


def is_spike(latest_share: float, baseline_share: float, config: Config) -> bool:
    if latest_share < config.warning_share_threshold:
        return False
    if baseline_share <= 0:
        return latest_share >= config.alert_share_threshold
    return latest_share >= baseline_share * config.spike_multiplier


def write_outputs(
    output_dir: Path,
    input_path: Path,
    summary: dict[str, Any],
    dry_run: bool,
) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    queue_path = output_dir / "ga4-fix-queue.csv"
    summary_path = output_dir / "summary.json"
    report_path = output_dir / "dry-run-summary.md"

    with queue_path.open("w", newline="") as handle:
        fieldnames = [
            "severity",
            "issue_type",
            "date",
            "source_medium",
            "channel_group",
            "sessions",
            "session_share",
            "likely_cause",
            "suggested_check",
        ]
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for issue in summary["queue_issues"]:
            writer.writerow(issue)

    summary_path.write_text(json.dumps(summary, indent=2) + "\n")
    report_path.write_text(render_markdown_report(input_path, summary, dry_run))


def render_markdown_report(input_path: Path, summary: dict[str, Any], dry_run: bool) -> str:
    issue_lines = []
    for issue in summary["queue_issues"]:
        issue_lines.append(
            (
                f"- `{issue['severity']}` `{issue['issue_type']}`: "
                f"{issue['source_medium']} / {issue['channel_group']} "
                f"({issue['sessions']} sessions, {format_share(issue['session_share'])}). "
                f"{issue['likely_cause']} Check: {issue['suggested_check']}"
            )
        )

    if not issue_lines:
        issue_lines.append("- No issues crossed the configured thresholds in the latest export.")

    run_label = "Safe local dry run" if dry_run else "Local run"
    return "\n".join(
        [
            "# GA4 Unassigned Audit Report",
            "",
            f"Run mode: {run_label}",
            f"Input file: `{input_path}`",
            f"Latest date reviewed: {summary['latest_date']}",
            "",
            "## Latest-day summary",
            "",
            f"- Total sessions: {summary['latest_total_sessions']}",
            f"- `(not set)` sessions: {summary['latest_not_set_sessions']} ({format_share(summary['latest_not_set_share'])})",
            f"- `Unassigned` sessions: {summary['latest_unassigned_sessions']} ({format_share(summary['latest_unassigned_share'])})",
            f"- Baseline `(not set)` share: {format_share(summary['baseline_not_set_share'])}",
            f"- Baseline `Unassigned` share: {format_share(summary['baseline_unassigned_share'])}",
            "",
            "## Review queue",
            "",
            *issue_lines,
            "",
            "## Boundary",
            "",
            "This script reads a local GA4 traffic acquisition export, applies rule-based checks, and writes a review queue. It never connects to GA4, edits tags, or changes live campaign settings.",
        ]
    ) + "\n"


def format_share(value: float) -> str:
    return f"{value * 100:.1f}%"


def main() -> None:
    args = parse_args()
    input_path = Path(args.input)
    config_path = Path(args.config)
    output_dir = Path(args.output_dir)

    config = load_config(config_path)
    rows = read_rows(input_path, config)
    summary = compute_summary(rows, config)
    write_outputs(output_dir, input_path, summary, args.dry_run)


if __name__ == "__main__":
    main()
