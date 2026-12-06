#!/usr/bin/env python3
"""Build a read-only Google Ads landing-page GCLID readiness audit from local CSV exports."""

from __future__ import annotations

import argparse
import csv
import json
import re
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple


DEFAULT_CONFIG = {
    "url_column_aliases": [
        "Final URL",
        "Final Url",
        "Landing Page",
        "Landing page",
        "URL",
        "Url",
        "Page URL",
    ],
    "label_column_aliases": [
        "Campaign",
        "Campaign name",
        "Ad group",
        "Ad group name",
        "Asset group",
        "Landing page",
        "Label",
        "Notes",
    ],
    "timeout_seconds": 8,
    "max_redirects": 5,
    "max_rows": 250,
    "test_parameter_name": "gclid",
    "test_parameter_value": "TesTER-123",
    "user_agent": "Ockhira-gclid-readiness-audit/1.0",
    "high_priority_score": 80,
    "medium_priority_score": 55,
}

REDIRECT_CODES = {301, 302, 303, 307, 308}


@dataclass(frozen=True)
class LandingPageRow:
    label: str
    url: str
    source_file: str
    row_number: int


@dataclass(frozen=True)
class ProbeResult:
    issue_type: str
    status_code: Optional[int]
    original_url: str
    probe_url: str
    final_url: str
    redirect_count: int
    parameter_present: bool
    parameter_unchanged: bool
    confidence: str
    notes: str


@dataclass(frozen=True)
class Finding:
    priority: str
    score: int
    label: str
    issue_type: str
    status_code: Optional[int]
    original_url: str
    probe_url: str
    final_url: str
    redirect_count: int
    parameter_present: bool
    parameter_unchanged: bool
    confidence: str
    notes: str
    recommended_review: str
    source_file: str
    row_number: int


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Read one or more landing-page CSV exports, probe each URL with a test GCLID, "
            "and write a reviewable local audit without signing into Google Ads."
        )
    )
    parser.add_argument(
        "--landing-pages-csv",
        dest="landing_pages_csv",
        action="append",
        required=True,
        type=Path,
        help="Path to a CSV that contains landing page URLs. Repeat for multiple exports.",
    )
    parser.add_argument(
        "--output-dir",
        required=True,
        type=Path,
        help="Directory for the queue CSV, Markdown summary, and JSON summary.",
    )
    parser.add_argument("--config", type=Path, help="Optional JSON config to override aliases or thresholds.")
    parser.add_argument(
        "--as-of-date",
        type=str,
        help="Optional YYYY-MM-DD date for reproducible dry runs and reports.",
    )
    parser.add_argument("--dry-run", action="store_true", help="Label the output as a safe local dry run.")
    return parser.parse_args(argv)


def parse_as_of_date(raw: Optional[str]) -> date:
    if raw:
        return datetime.strptime(raw, "%Y-%m-%d").date()
    return date.today()


def load_config(path: Optional[Path]) -> Dict[str, object]:
    config = json.loads(json.dumps(DEFAULT_CONFIG))
    if path is None:
        return config
    payload = json.loads(path.read_text(encoding="utf-8"))
    config.update(payload)
    return config


def normalize_whitespace(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip())


def resolve_value(row: Dict[str, str], aliases: Iterable[str]) -> str:
    for alias in aliases:
        if alias in row and row[alias] is not None:
            return normalize_whitespace(row[alias])
    return ""


def read_rows(paths: Sequence[Path], config: Dict[str, object]) -> Tuple[List[LandingPageRow], int]:
    rows: List[LandingPageRow] = []
    scanned = 0
    max_rows = int(config["max_rows"])
    for path in paths:
        with path.open(newline="", encoding="utf-8-sig") as handle:
            reader = csv.DictReader(handle)
            if reader.fieldnames is None:
                raise ValueError(f"{path} has no header row.")
            for index, raw_row in enumerate(reader, start=2):
                scanned += 1
                if len(rows) >= max_rows:
                    raise ValueError(f"Configured max_rows={max_rows} reached. Split the export into smaller batches.")
                url = resolve_value(raw_row, config["url_column_aliases"])  # type: ignore[arg-type]
                if not url:
                    continue
                label = resolve_value(raw_row, config["label_column_aliases"])  # type: ignore[arg-type]
                rows.append(
                    LandingPageRow(
                        label=label or "Unlabelled landing page",
                        url=url,
                        source_file=path.name,
                        row_number=index,
                    )
                )
    return rows, scanned


def build_probe_url(url: str, parameter_name: str, parameter_value: str) -> str:
    parsed = urllib.parse.urlsplit(url)
    query_pairs = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
    filtered_pairs = [(key, value) for key, value in query_pairs if key != parameter_name]
    filtered_pairs.append((parameter_name, parameter_value))
    updated_query = urllib.parse.urlencode(filtered_pairs, doseq=True)
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, updated_query, parsed.fragment))


def parameter_state(final_url: str, parameter_name: str, parameter_value: str) -> Tuple[bool, bool]:
    parsed = urllib.parse.urlsplit(final_url)
    query_pairs = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
    values = [value for key, value in query_pairs if key == parameter_name]
    if not values:
        return False, False
    return True, any(value == parameter_value for value in values)


class NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        return None


def probe_url(url: str, config: Dict[str, object]) -> ProbeResult:
    parameter_name = str(config["test_parameter_name"])
    parameter_value = str(config["test_parameter_value"])
    timeout_seconds = int(config["timeout_seconds"])
    max_redirects = int(config["max_redirects"])
    probe = build_probe_url(url, parameter_name, parameter_value)
    opener = urllib.request.build_opener(NoRedirectHandler)

    current_url = probe
    seen_urls = {current_url}
    redirect_count = 0

    for _ in range(max_redirects + 1):
        request = urllib.request.Request(current_url, headers={"User-Agent": str(config["user_agent"])})
        try:
            with opener.open(request, timeout=timeout_seconds) as response:
                final_url = response.geturl() or current_url
                status_code = response.getcode()
                present, unchanged = parameter_state(final_url, parameter_name, parameter_value)
                if not present:
                    return ProbeResult(
                        issue_type="missing_parameter",
                        status_code=status_code,
                        original_url=url,
                        probe_url=probe,
                        final_url=final_url,
                        redirect_count=redirect_count,
                        parameter_present=present,
                        parameter_unchanged=unchanged,
                        confidence="high" if redirect_count else "medium",
                        notes="The landing page loaded, but the test click ID was missing from the final URL.",
                    )
                if not unchanged:
                    return ProbeResult(
                        issue_type="mutated_parameter",
                        status_code=status_code,
                        original_url=url,
                        probe_url=probe,
                        final_url=final_url,
                        redirect_count=redirect_count,
                        parameter_present=present,
                        parameter_unchanged=unchanged,
                        confidence="high",
                        notes="The landing page loaded, but the click ID value changed before the final URL settled.",
                    )
                return ProbeResult(
                    issue_type="ok",
                    status_code=status_code,
                    original_url=url,
                    probe_url=probe,
                    final_url=final_url,
                    redirect_count=redirect_count,
                    parameter_present=present,
                    parameter_unchanged=unchanged,
                    confidence="high" if redirect_count else "medium",
                    notes="The test click ID survived the request path unchanged.",
                )
        except urllib.error.HTTPError as exc:
            if exc.code in REDIRECT_CODES:
                location = exc.headers.get("Location")
                if not location:
                    exc.close()
                    return ProbeResult(
                        issue_type="missing_redirect_target",
                        status_code=exc.code,
                        original_url=url,
                        probe_url=probe,
                        final_url=current_url,
                        redirect_count=redirect_count,
                        parameter_present=False,
                        parameter_unchanged=False,
                        confidence="high",
                        notes="The server returned a redirect without a Location header.",
                    )
                redirect_count += 1
                next_url = urllib.parse.urljoin(current_url, location)
                if next_url in seen_urls:
                    exc.close()
                    return ProbeResult(
                        issue_type="redirect_loop",
                        status_code=exc.code,
                        original_url=url,
                        probe_url=probe,
                        final_url=next_url,
                        redirect_count=redirect_count,
                        parameter_present=False,
                        parameter_unchanged=False,
                        confidence="high",
                        notes="The landing page redirect looped before the click ID could settle.",
                    )
                seen_urls.add(next_url)
                current_url = next_url
                exc.close()
                continue
            exc.close()
            return ProbeResult(
                issue_type="http_error",
                status_code=exc.code,
                original_url=url,
                probe_url=probe,
                final_url=exc.geturl() or current_url,
                redirect_count=redirect_count,
                parameter_present=False,
                parameter_unchanged=False,
                confidence="high",
                notes=f"The landing page returned HTTP {exc.code} after adding the test click ID.",
            )
        except urllib.error.URLError as exc:
            return ProbeResult(
                issue_type="network_error",
                status_code=None,
                original_url=url,
                probe_url=probe,
                final_url=current_url,
                redirect_count=redirect_count,
                parameter_present=False,
                parameter_unchanged=False,
                confidence="medium",
                notes=f"Network probe failed: {exc.reason}",
            )

    return ProbeResult(
        issue_type="too_many_redirects",
        status_code=None,
        original_url=url,
        probe_url=probe,
        final_url=current_url,
        redirect_count=redirect_count,
        parameter_present=False,
        parameter_unchanged=False,
        confidence="high",
        notes="The landing page exceeded the redirect limit before the click ID could settle.",
    )


def recommended_review(issue_type: str) -> str:
    recommendations = {
        "ok": "No action needed. Keep this URL in the pilot sample as a passing control.",
        "missing_parameter": "Review the redirect or rewrite rule and confirm the final landing page preserves gclid unchanged.",
        "mutated_parameter": "Review any redirect or JavaScript that rewrites query parameters before the page settles.",
        "http_error": "Open the landing page with a test gclid in a browser and confirm the page still returns 200.",
        "network_error": "Retry from a network that can reach the landing page, then confirm the page loads with a test gclid.",
        "redirect_loop": "Fix the redirect chain before relying on this landing page for paid traffic measurement.",
        "too_many_redirects": "Reduce redirect hops and confirm the final page preserves gclid before sending ad traffic.",
        "missing_redirect_target": "Fix the broken redirect response before relying on this landing page.",
    }
    return recommendations[issue_type]


def score_result(result: ProbeResult) -> int:
    if result.issue_type == "http_error":
        return 95
    if result.issue_type in {"redirect_loop", "too_many_redirects", "missing_redirect_target"}:
        return 92
    if result.issue_type == "missing_parameter":
        return 90 if result.redirect_count else 82
    if result.issue_type == "mutated_parameter":
        return 78
    if result.issue_type == "network_error":
        return 60
    if result.redirect_count:
        return 22
    return 10


def priority_for_score(score: int, config: Dict[str, object]) -> str:
    if score >= int(config["high_priority_score"]):
        return "high"
    if score >= int(config["medium_priority_score"]):
        return "medium"
    return "low"


def build_findings(rows: Sequence[LandingPageRow], config: Dict[str, object]) -> Tuple[List[Finding], int]:
    cache: Dict[str, ProbeResult] = {}
    findings: List[Finding] = []
    for row in rows:
        if row.url not in cache:
            cache[row.url] = probe_url(row.url, config)
        result = cache[row.url]
        score = score_result(result)
        findings.append(
            Finding(
                priority=priority_for_score(score, config),
                score=score,
                label=row.label,
                issue_type=result.issue_type,
                status_code=result.status_code,
                original_url=result.original_url,
                probe_url=result.probe_url,
                final_url=result.final_url,
                redirect_count=result.redirect_count,
                parameter_present=result.parameter_present,
                parameter_unchanged=result.parameter_unchanged,
                confidence=result.confidence,
                notes=result.notes,
                recommended_review=recommended_review(result.issue_type),
                source_file=row.source_file,
                row_number=row.row_number,
            )
        )
    findings.sort(key=lambda item: (-item.score, item.label.lower(), item.original_url.lower()))
    return findings, len(cache)


def write_csv(path: Path, findings: Sequence[Finding]) -> None:
    fieldnames = [
        "priority",
        "score",
        "label",
        "issue_type",
        "status_code",
        "original_url",
        "probe_url",
        "final_url",
        "redirect_count",
        "parameter_present",
        "parameter_unchanged",
        "confidence",
        "notes",
        "recommended_review",
        "source_file",
        "row_number",
    ]
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for finding in findings:
            writer.writerow(asdict(finding))


def write_json(path: Path, findings: Sequence[Finding], summary: Dict[str, object]) -> None:
    payload = {
        "summary": summary,
        "findings": [asdict(finding) for finding in findings],
    }
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def markdown_summary(
    findings: Sequence[Finding],
    as_of: date,
    scanned_rows: int,
    unique_urls: int,
    dry_run: bool,
) -> str:
    issue_counts: Dict[str, int] = {}
    for finding in findings:
        issue_counts[finding.issue_type] = issue_counts.get(finding.issue_type, 0) + 1

    lines = [
        "# Google Ads GCLID Readiness Audit",
        "",
        f"As of date: {as_of.isoformat()}",
        f"Mode: {'safe local dry run' if dry_run else 'live landing-page probe against supplied URLs'}",
        f"Rows scanned: {scanned_rows}",
        f"Unique URLs probed: {unique_urls}",
        f"Rows in review queue: {len(findings)}",
        "",
        "## Issue mix",
        "",
        "| Issue type | Count |",
        "|---|---:|",
    ]
    for issue_type, count in sorted(issue_counts.items(), key=lambda item: (-item[1], item[0])):
        lines.append(f"| {issue_type} | {count} |")

    lines.extend(
        [
            "",
            "## Highest-priority rows",
            "",
            "| Priority | Score | Label | Issue | Status | Redirects | Recommended review |",
            "|---|---:|---|---|---:|---:|---|",
        ]
    )
    for finding in findings[:10]:
        status = "" if finding.status_code is None else str(finding.status_code)
        lines.append(
            f"| {finding.priority} | {finding.score} | {finding.label} | {finding.issue_type} | "
            f"{status} | {finding.redirect_count} | {finding.recommended_review} |"
        )
    return "\n".join(lines) + "\n"


def run(argv: Optional[Sequence[str]] = None) -> Dict[str, object]:
    args = parse_args(argv)
    config = load_config(args.config)
    as_of = parse_as_of_date(args.as_of_date)
    rows, scanned_rows = read_rows(args.landing_pages_csv, config)
    findings, unique_urls = build_findings(rows, config)

    args.output_dir.mkdir(parents=True, exist_ok=True)
    write_csv(args.output_dir / "gclid_readiness_queue.csv", findings)
    summary = {
        "as_of_date": as_of.isoformat(),
        "dry_run": bool(args.dry_run),
        "rows_scanned": scanned_rows,
        "queue_rows": len(findings),
        "unique_urls": unique_urls,
    }
    write_json(args.output_dir / "gclid_readiness_queue.json", findings, summary)
    (args.output_dir / "gclid_readiness_summary.md").write_text(
        markdown_summary(findings, as_of, scanned_rows, unique_urls, args.dry_run),
        encoding="utf-8",
    )
    return summary


def main() -> None:
    run()


if __name__ == "__main__":
    main()
