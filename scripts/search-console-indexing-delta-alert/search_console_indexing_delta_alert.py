#!/usr/bin/env python3
"""Build a local Search Console page-indexing delta queue from exported CSV snapshots."""

from __future__ import annotations

import argparse
import csv
import json
import re
from collections import Counter
from dataclasses import asdict, dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Set, Tuple


DEFAULT_CONFIG = {
    "url_column_aliases": ["URL", "Page", "Example URL", "Address"],
    "reason_column_aliases": ["Reason", "Issue", "Status", "Why pages aren't indexed"],
    "max_rows_per_snapshot": 5000,
    "reason_weights": {
        "server error": 95,
        "redirect error": 90,
        "blocked by robots.txt": 88,
        "blocked due to access forbidden (403)": 88,
        "submitted url marked noindex": 86,
        "page with redirect": 84,
        "soft 404": 82,
        "not found (404)": 80,
        "crawled currently not indexed": 76,
        "discovered currently not indexed": 72,
        "duplicate without user-selected canonical": 52,
        "alternate page with proper canonical tag": 16,
    },
    "high_priority_score": 80,
    "medium_priority_score": 55,
}


@dataclass(frozen=True)
class SnapshotRow:
    url: str
    reason: str
    source_file: str
    row_number: int


@dataclass(frozen=True)
class Finding:
    delta_type: str
    priority: str
    score: int
    url: str
    current_reason: str
    previous_reason: str
    source_file: str
    row_number: int
    review_note: str


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Compare two local folders of Search Console page-indexing CSV snapshots and "
            "write a ranked queue of newly affected, changed, and resolved URLs."
        )
    )
    parser.add_argument("--previous-snapshot-dir", required=True, type=Path)
    parser.add_argument("--current-snapshot-dir", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--config", type=Path)
    parser.add_argument("--as-of-date", type=str, help="Optional YYYY-MM-DD for reproducible reports.")
    parser.add_argument("--dry-run", action="store_true", help="Label the outputs as a safe local dry run.")
    return parser.parse_args(argv)


def parse_as_of_date(raw: Optional[str]) -> date:
    if raw:
        return datetime.strptime(raw, "%Y-%m-%d").date()
    return date.today()


def load_config(path: Optional[Path]) -> Dict[str, object]:
    config = json.loads(json.dumps(DEFAULT_CONFIG))
    if path is None:
        return config
    user_config = json.loads(path.read_text(encoding="utf-8"))
    config.update(user_config)
    return config


def normalize(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip())


def slug_to_reason(path: Path) -> str:
    base = path.stem
    base = re.sub(r"^\d{4}-\d{2}-\d{2}[_-]?", "", base)
    base = base.replace("_", " ").replace("-", " ")
    return normalize(base)


def choose_value(row: Dict[str, str], aliases: Iterable[str]) -> str:
    for alias in aliases:
        if alias in row and row[alias]:
            return normalize(row[alias])
    return ""


def read_snapshot(snapshot_dir: Path, config: Dict[str, object]) -> List[SnapshotRow]:
    if not snapshot_dir.is_dir():
        raise ValueError(f"{snapshot_dir} is not a directory.")
    paths = sorted(snapshot_dir.glob("*.csv"))
    if not paths:
        raise ValueError(f"{snapshot_dir} does not contain any CSV files.")

    rows: List[SnapshotRow] = []
    limit = int(config["max_rows_per_snapshot"])
    for path in paths:
        with path.open(newline="", encoding="utf-8-sig") as handle:
            reader = csv.DictReader(handle)
            if reader.fieldnames is None:
                raise ValueError(f"{path} has no header row.")
            inferred_reason = slug_to_reason(path)
            for row_number, raw_row in enumerate(reader, start=2):
                if len(rows) >= limit:
                    raise ValueError(
                        f"Configured max_rows_per_snapshot={limit} reached while reading {snapshot_dir}."
                    )
                url = choose_value(raw_row, config["url_column_aliases"])
                if not url:
                    continue
                reason = choose_value(raw_row, config["reason_column_aliases"]) or inferred_reason
                rows.append(
                    SnapshotRow(
                        url=url,
                        reason=reason,
                        source_file=path.name,
                        row_number=row_number,
                    )
                )
    return rows


def index_rows(rows: Sequence[SnapshotRow]) -> Dict[str, SnapshotRow]:
    indexed: Dict[str, SnapshotRow] = {}
    for row in rows:
        indexed[row.url] = row
    return indexed


def score_reason(reason: str, config: Dict[str, object]) -> int:
    normalized = reason.lower()
    best = 50
    for key, score in config["reason_weights"].items():
        if key in normalized:
            best = max(best, int(score))
    return best


def make_priority(score: int, config: Dict[str, object]) -> str:
    if score >= int(config["high_priority_score"]):
        return "high"
    if score >= int(config["medium_priority_score"]):
        return "medium"
    return "low"


def build_findings(
    previous_rows: Sequence[SnapshotRow],
    current_rows: Sequence[SnapshotRow],
    config: Dict[str, object],
) -> List[Finding]:
    previous = index_rows(previous_rows)
    current = index_rows(current_rows)
    findings: List[Finding] = []

    for url, current_row in current.items():
        previous_row = previous.get(url)
        if previous_row is None:
            score = score_reason(current_row.reason, config)
            findings.append(
                Finding(
                    delta_type="new_issue",
                    priority=make_priority(score, config),
                    score=score,
                    url=url,
                    current_reason=current_row.reason,
                    previous_reason="",
                    source_file=current_row.source_file,
                    row_number=current_row.row_number,
                    review_note="Inspect the live URL and the reason bucket in Search Console.",
                )
            )
        elif normalize(previous_row.reason).lower() != normalize(current_row.reason).lower():
            score = min(95, score_reason(current_row.reason, config) + 5)
            findings.append(
                Finding(
                    delta_type="reason_changed",
                    priority=make_priority(score, config),
                    score=score,
                    url=url,
                    current_reason=current_row.reason,
                    previous_reason=previous_row.reason,
                    source_file=current_row.source_file,
                    row_number=current_row.row_number,
                    review_note="Check why the URL moved buckets before asking for reindexing.",
                )
            )

    for url, previous_row in previous.items():
        if url not in current:
            score = max(10, score_reason(previous_row.reason, config) - 45)
            findings.append(
                Finding(
                    delta_type="resolved",
                    priority=make_priority(score, config),
                    score=score,
                    url=url,
                    current_reason="",
                    previous_reason=previous_row.reason,
                    source_file=previous_row.source_file,
                    row_number=previous_row.row_number,
                    review_note="Confirm the URL is intentionally absent or reclassified in the latest export.",
                )
            )

    findings.sort(key=lambda item: (-item.score, item.delta_type, item.url))
    return findings


def summarize_reasons(rows: Sequence[SnapshotRow]) -> Dict[str, int]:
    counter = Counter(row.reason for row in rows)
    return dict(sorted(counter.items(), key=lambda item: (-item[1], item[0].lower())))


def write_csv(path: Path, findings: Sequence[Finding]) -> None:
    fieldnames = list(asdict(findings[0]).keys()) if findings else [
        "delta_type",
        "priority",
        "score",
        "url",
        "current_reason",
        "previous_reason",
        "source_file",
        "row_number",
        "review_note",
    ]
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for finding in findings:
            writer.writerow(asdict(finding))


def markdown_table(findings: Sequence[Finding], limit: int = 12) -> str:
    head = [
        "| Delta | Priority | Score | URL | Current reason | Previous reason |",
        "|---|---|---:|---|---|---|",
    ]
    for finding in list(findings)[:limit]:
        head.append(
            "| {delta_type} | {priority} | {score} | {url} | {current_reason} | {previous_reason} |".format(
                delta_type=finding.delta_type,
                priority=finding.priority,
                score=finding.score,
                url=finding.url,
                current_reason=finding.current_reason or "-",
                previous_reason=finding.previous_reason or "-",
            )
        )
    return "\n".join(head)


def write_markdown(
    path: Path,
    findings: Sequence[Finding],
    previous_rows: Sequence[SnapshotRow],
    current_rows: Sequence[SnapshotRow],
    as_of_date: date,
    dry_run: bool,
) -> None:
    current_counts = summarize_reasons(current_rows)
    previous_counts = summarize_reasons(previous_rows)
    delta_counts = Counter(finding.delta_type for finding in findings)
    top_rows = markdown_table(findings)
    report = f"""# Search Console Indexing Delta Alert

Date: {as_of_date.isoformat()}
Mode: {"Safe local dry run" if dry_run else "Local report build"}

## What changed

- Previous snapshot rows: {len(previous_rows)}
- Current snapshot rows: {len(current_rows)}
- New issues: {delta_counts.get("new_issue", 0)}
- Reason changes: {delta_counts.get("reason_changed", 0)}
- Resolved URLs: {delta_counts.get("resolved", 0)}

## Current reason counts

```json
{json.dumps(current_counts, indent=2)}
```

## Previous reason counts

```json
{json.dumps(previous_counts, indent=2)}
```

## Ranked queue

{top_rows}
"""
    path.write_text(report, encoding="utf-8")


def write_summary_json(
    path: Path,
    findings: Sequence[Finding],
    previous_rows: Sequence[SnapshotRow],
    current_rows: Sequence[SnapshotRow],
    as_of_date: date,
    dry_run: bool,
) -> None:
    payload = {
        "as_of_date": as_of_date.isoformat(),
        "mode": "safe_local_dry_run" if dry_run else "local_report_build",
        "previous_snapshot_rows": len(previous_rows),
        "current_snapshot_rows": len(current_rows),
        "delta_counts": dict(Counter(finding.delta_type for finding in findings)),
        "current_reason_counts": summarize_reasons(current_rows),
        "previous_reason_counts": summarize_reasons(previous_rows),
        "findings": [asdict(finding) for finding in findings],
    }
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def run(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    config = load_config(args.config)
    as_of_date = parse_as_of_date(args.as_of_date)
    previous_rows = read_snapshot(args.previous_snapshot_dir, config)
    current_rows = read_snapshot(args.current_snapshot_dir, config)
    findings = build_findings(previous_rows, current_rows, config)

    args.output_dir.mkdir(parents=True, exist_ok=True)
    write_csv(args.output_dir / "indexing-delta-findings.csv", findings)
    write_markdown(
        args.output_dir / "indexing-delta-report.md",
        findings,
        previous_rows,
        current_rows,
        as_of_date,
        args.dry_run,
    )
    write_summary_json(
        args.output_dir / "indexing-delta-summary.json",
        findings,
        previous_rows,
        current_rows,
        as_of_date,
        args.dry_run,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(run())
