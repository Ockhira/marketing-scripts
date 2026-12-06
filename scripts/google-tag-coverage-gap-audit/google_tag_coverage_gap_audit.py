#!/usr/bin/env python3
"""Build a read-only Google tag coverage gap audit from local exports."""

from __future__ import annotations

import argparse
import csv
import json
import re
from collections import Counter
from dataclasses import asdict, dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple
from urllib.parse import urlsplit


DEFAULT_CONFIG = {
    "base_url": "https://example.com",
    "columns": {
        "url": ["URL", "Url", "url"],
        "tag_status": ["Tag status", "Tag Status", "status"],
        "included_status": ["Included status", "Included Status", "included_status"],
    },
    "ignored_included_statuses": ["ignored"],
    "non_html_extensions": [
        ".pdf",
        ".xml",
        ".json",
        ".csv",
        ".txt",
        ".zip",
        ".jpg",
        ".jpeg",
        ".png",
        ".gif",
        ".svg",
        ".webp",
        ".mp4",
        ".mp3",
    ],
    "admin_path_tokens": ["wp-admin", "wp-login", "admin", "login", "cart.js", "checkouts"],
    "high_priority_score": 80,
    "medium_priority_score": 60,
}


RE_GTAG_CONFIG = re.compile(r"gtag\s*\(\s*['\"]config['\"]", re.I)
RE_GTM_ID = re.compile(r"GTM-[A-Z0-9]+", re.I)
RE_MEASUREMENT_ID = re.compile(r"\b(?:G-|AW-|DC-)[A-Z0-9-]+\b", re.I)
UA_MARKERS = ("google-analytics.com/analytics.js", "google-analytics.com/ga.js", "ua-", "__gatracker")
TARGET_STATUSES = {"not tagged", "no recent activity"}


@dataclass(frozen=True)
class CoverageRow:
    url: str
    tag_status: str
    included_status: str
    source_file: str
    row_number: int


@dataclass(frozen=True)
class HtmlSignal:
    observed_url: str
    file_path: str
    found_google_tag: bool
    found_gtm_container: bool
    found_gtag_loader: bool
    found_gtag_config: bool
    found_legacy_ua: bool
    measurement_ids: Tuple[str, ...]


@dataclass(frozen=True)
class Finding:
    priority: str
    score: int
    issue_type: str
    url: str
    tag_status: str
    included_status: str
    reason: str
    recommended_review: str
    source_file: str
    row_number: int
    matched_local_file: str


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Read local Google Tag coverage CSV exports plus optional mirrored HTML and "
            "build a review queue for missing tags, false positives, and URL-variant noise."
        )
    )
    parser.add_argument(
        "--coverage-csv",
        dest="coverage_csv",
        action="append",
        required=True,
        type=Path,
        help="Path to a Tag coverage CSV export. Repeat for multiple exports.",
    )
    parser.add_argument(
        "--html-root",
        type=Path,
        default=None,
        help="Optional directory with local HTML that mirrors site URLs.",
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


def normalize_text(value: str) -> str:
    return " ".join(value.strip().lower().split())


def first_value(record: Dict[str, str], aliases: Iterable[str]) -> str:
    for alias in aliases:
        if alias in record:
            return record.get(alias, "").strip()
    return ""


def coerce_url(raw_url: str, base_url: str) -> str:
    candidate = raw_url.strip()
    if not candidate:
        return ""
    if candidate.startswith("//"):
        candidate = f"https:{candidate}"
    elif candidate.startswith("/"):
        candidate = f"{base_url.rstrip('/')}{candidate}"
    elif "://" not in candidate:
        candidate = f"https://{candidate}"
    return candidate


def url_parts(raw_url: str, base_url: str) -> Tuple[str, str]:
    url = coerce_url(raw_url, base_url)
    parts = urlsplit(url)
    host = parts.netloc.lower()
    if host.startswith("www."):
        host = host[4:]
    path = parts.path or "/"
    if path != "/":
        path = path.rstrip("/")
    return host, path


def canonical_key(raw_url: str, base_url: str) -> str:
    host, path = url_parts(raw_url, base_url)
    return f"{host}{path.lower() or '/'}"


def variant_signature(raw_url: str, base_url: str) -> Tuple[str, str]:
    host, path = url_parts(raw_url, base_url)
    return host, path


def is_non_html_asset(raw_url: str, config: Dict) -> bool:
    _, path = url_parts(raw_url, config["base_url"])
    suffix = Path(path).suffix.lower()
    return bool(suffix and suffix in set(config["non_html_extensions"]))


def is_admin_or_private_path(raw_url: str, config: Dict) -> bool:
    _, path = url_parts(raw_url, config["base_url"])
    lowered_parts = [part.lower() for part in path.split("/") if part]
    lowered_path = "/".join(lowered_parts)
    return any(token in lowered_path for token in config["admin_path_tokens"])


def relative_path_to_url(base_url: str, relative_path: Path) -> str:
    pieces = list(relative_path.parts)
    if pieces and pieces[-1].lower() == "index.html":
        pieces = pieces[:-1]
    elif relative_path.suffix.lower() in {".html", ".htm"}:
        pieces[-1] = relative_path.stem
    path = "/".join(pieces)
    if not path:
        return f"{base_url.rstrip('/')}/"
    return f"{base_url.rstrip('/')}/{path}"


def detect_html_signals(html_text: str) -> Tuple[bool, bool, bool, bool, bool, Tuple[str, ...]]:
    lowered = html_text.lower()
    found_gtm_container = "googletagmanager.com/gtm.js" in lowered or bool(RE_GTM_ID.search(html_text))
    found_gtag_loader = "googletagmanager.com/gtag/js" in lowered
    found_gtag_config = bool(RE_GTAG_CONFIG.search(html_text))
    found_legacy_ua = any(marker in lowered for marker in UA_MARKERS)
    found_google_tag = found_gtm_container or found_gtag_loader
    measurement_ids = tuple(sorted(set(RE_MEASUREMENT_ID.findall(html_text))))
    return (
        found_google_tag,
        found_gtm_container,
        found_gtag_loader,
        found_gtag_config,
        found_legacy_ua,
        measurement_ids,
    )


def load_html_signals(root: Optional[Path], config: Dict) -> Dict[str, HtmlSignal]:
    if root is None:
        return {}
    signals: Dict[str, HtmlSignal] = {}
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in {".html", ".htm"}:
            continue
        relative_path = path.relative_to(root)
        observed_url = relative_path_to_url(config["base_url"], relative_path)
        (
            found_google_tag,
            found_gtm_container,
            found_gtag_loader,
            found_gtag_config,
            found_legacy_ua,
            measurement_ids,
        ) = detect_html_signals(path.read_text(encoding="utf-8"))
        signals[canonical_key(observed_url, config["base_url"])] = HtmlSignal(
            observed_url=observed_url,
            file_path=str(relative_path),
            found_google_tag=found_google_tag,
            found_gtm_container=found_gtm_container,
            found_gtag_loader=found_gtag_loader,
            found_gtag_config=found_gtag_config,
            found_legacy_ua=found_legacy_ua,
            measurement_ids=measurement_ids,
        )
    return signals


def load_rows(paths: Sequence[Path], config: Dict) -> List[CoverageRow]:
    rows: List[CoverageRow] = []
    columns = config["columns"]
    ignored_statuses = {normalize_text(item) for item in config["ignored_included_statuses"]}
    for path in paths:
        with path.open(encoding="utf-8", newline="") as handle:
            reader = csv.DictReader(handle)
            for idx, record in enumerate(reader, start=2):
                row = CoverageRow(
                    url=first_value(record, columns["url"]),
                    tag_status=first_value(record, columns["tag_status"]),
                    included_status=first_value(record, columns["included_status"]),
                    source_file=path.name,
                    row_number=idx,
                )
                if not row.url:
                    continue
                if normalize_text(row.included_status) in ignored_statuses:
                    continue
                rows.append(row)
    return rows


def priority_for(score: int, config: Dict) -> str:
    if score >= config["high_priority_score"]:
        return "high"
    if score >= config["medium_priority_score"]:
        return "medium"
    return "low"


def add_finding(
    findings: List[Finding],
    row: CoverageRow,
    config: Dict,
    score: int,
    issue_type: str,
    reason: str,
    recommended_review: str,
    matched_local_file: str = "",
) -> None:
    findings.append(
        Finding(
            priority=priority_for(score, config),
            score=score,
            issue_type=issue_type,
            url=row.url,
            tag_status=row.tag_status,
            included_status=row.included_status,
            reason=reason,
            recommended_review=recommended_review,
            source_file=row.source_file,
            row_number=row.row_number,
            matched_local_file=matched_local_file,
        )
    )


def same_path_different_case(left: str, right: str, base_url: str) -> bool:
    left_host, left_path = variant_signature(left, base_url)
    right_host, right_path = variant_signature(right, base_url)
    return (
        left_host == right_host
        and left_path.lower() == right_path.lower()
        and left_path != right_path
    )


def different_url_variant(left: str, right: str, base_url: str) -> bool:
    left_host, left_path = variant_signature(left, base_url)
    right_host, right_path = variant_signature(right, base_url)
    return left_host == right_host and left_path.lower().rstrip("/") == right_path.lower().rstrip("/")


def audit_rows(rows: Sequence[CoverageRow], html_signals: Dict[str, HtmlSignal], config: Dict, as_of_date: str) -> Dict:
    findings: List[Finding] = []
    grouped_rows: Dict[str, List[CoverageRow]] = {}
    for row in rows:
        grouped_rows.setdefault(canonical_key(row.url, config["base_url"]), []).append(row)

    for row in rows:
        status = normalize_text(row.tag_status)
        if status not in TARGET_STATUSES:
            continue

        key = canonical_key(row.url, config["base_url"])
        html_signal = html_signals.get(key)
        matching_group = grouped_rows.get(key, [])
        tagged_variants = [candidate for candidate in matching_group if normalize_text(candidate.tag_status) == "tagged"]

        if is_non_html_asset(row.url, config) or is_admin_or_private_path(row.url, config):
            add_finding(
                findings,
                row,
                config,
                30,
                "ignore_non_web_asset_or_admin",
                "This URL looks like a non-HTML asset or an admin path that should usually be ignored in Tag coverage.",
                "Confirm the page should never load JavaScript tracking. If so, ignore it in Tag coverage instead of debugging the snippet.",
            )
            continue

        if tagged_variants:
            tagged_url = tagged_variants[0].url
            if same_path_different_case(row.url, tagged_url, config["base_url"]):
                add_finding(
                    findings,
                    row,
                    config,
                    35,
                    "likely_case_variant_false_positive",
                    "A tagged row exists for the same URL path with different capitalization, which often produces duplicate untagged rows.",
                    "Verify the lowercase or canonical URL in Tag Assistant, then ignore the variant if the tagged page is correct.",
                    matched_local_file=html_signal.file_path if html_signal else "",
                )
                continue
            if different_url_variant(row.url, tagged_url, config["base_url"]):
                add_finding(
                    findings,
                    row,
                    config,
                    35,
                    "likely_url_variant_false_positive",
                    "A tagged row exists for the same URL after normalizing scheme, www, or trailing slash differences.",
                    "Verify the canonical variant in Tag Assistant, then ignore the duplicate URL if the tagged page is correct.",
                    matched_local_file=html_signal.file_path if html_signal else "",
                )
                continue

        if html_signal:
            if html_signal.found_legacy_ua and not html_signal.found_google_tag:
                add_finding(
                    findings,
                    row,
                    config,
                    70,
                    "legacy_universal_analytics_loader",
                    "Local HTML shows a legacy Universal Analytics loader without a standard Google tag or GTM container.",
                    "Replace or supplement the legacy loader with the current Google tag or GTM container before trusting coverage diagnostics.",
                    matched_local_file=html_signal.file_path,
                )

            if not html_signal.found_google_tag:
                add_finding(
                    findings,
                    row,
                    config,
                    90,
                    "missing_google_tag_snippet",
                    "The mirrored HTML does not contain a standard Google tag or GTM container on a page that should be measurable.",
                    "Check the template or layout for this page type and add the correct Google tag or GTM snippet before re-running Tag Assistant.",
                    matched_local_file=html_signal.file_path,
                )
                continue

            if html_signal.found_gtag_loader and not html_signal.found_gtag_config and not html_signal.found_gtm_container:
                add_finding(
                    findings,
                    row,
                    config,
                    85,
                    "missing_gtag_config_command",
                    "The mirrored HTML loads gtag.js but does not show a gtag config command, which can break measurement setup.",
                    "Place the gtag config command immediately after the loader or move the page type to GTM if that is the intended setup.",
                    matched_local_file=html_signal.file_path,
                )
                continue

            if status == "no recent activity":
                add_finding(
                    findings,
                    row,
                    config,
                    60,
                    "tag_present_but_needs_tag_assistant_recheck",
                    "Local HTML shows a Google tag, but Tag coverage still lists no recent activity.",
                    "Use Tag Assistant on the live page, confirm the tag fires, then wait up to 24 hours before ignoring or escalating the row.",
                    matched_local_file=html_signal.file_path,
                )
            else:
                add_finding(
                    findings,
                    row,
                    config,
                    55,
                    "tag_present_false_positive",
                    "Local HTML already contains a Google tag or GTM snippet, so this row is more likely a low-traffic or scanner false positive than a missing install.",
                    "Verify the live page in Tag Assistant, then ignore the row if the tag fires on the expected URL.",
                    matched_local_file=html_signal.file_path,
                )
            continue

        if status == "no recent activity":
            add_finding(
                findings,
                row,
                config,
                60,
                "needs_tag_assistant_recheck",
                "The export shows no recent activity and there is no mirrored HTML to confirm whether the tag is truly absent or just low traffic.",
                "Open the live URL in Tag Assistant before changing templates or assuming the page lost its tag.",
            )
        else:
            add_finding(
                findings,
                row,
                config,
                65,
                "needs_local_html_or_tag_assistant_verification",
                "The export shows a not-tagged page, but there is no mirrored HTML to separate a real install gap from a false positive.",
                "Fetch the page source or verify the live URL in Tag Assistant before changing code or ignoring the row.",
            )

    priority_counts = Counter(finding.priority for finding in findings)
    issue_counts = Counter(finding.issue_type for finding in findings)
    return {
        "generated_at": datetime.utcnow().isoformat(timespec="seconds") + "Z",
        "as_of_date": as_of_date,
        "summary": {
            "coverage_rows": len(rows),
            "html_pages_scanned": len(html_signals),
            "findings": len(findings),
            "high_priority": priority_counts.get("high", 0),
            "medium_priority": priority_counts.get("medium", 0),
            "low_priority": priority_counts.get("low", 0),
        },
        "issue_counts": dict(issue_counts),
        "findings": findings,
    }


def write_outputs(report: Dict, output_dir: Path) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    findings: List[Finding] = report["findings"]

    csv_path = output_dir / "google_tag_coverage_gap_audit.csv"
    with csv_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(asdict(findings[0]).keys()) if findings else list(asdict(Finding("", 0, "", "", "", "", "", "", "", 0, "")).keys()))
        writer.writeheader()
        for finding in findings:
            writer.writerow(asdict(finding))

    json_path = output_dir / "google_tag_coverage_gap_audit.json"
    with json_path.open("w", encoding="utf-8") as handle:
        json.dump(
            {
                **report,
                "findings": [asdict(finding) for finding in findings],
            },
            handle,
            indent=2,
        )

    markdown_path = output_dir / "google_tag_coverage_gap_audit.md"
    lines = [
        "# Google Tag Coverage Gap Audit",
        "",
        f"Verification date: {report['as_of_date']}",
        "",
        "## Summary",
        "",
        f"- Coverage rows reviewed: {report['summary']['coverage_rows']}",
        f"- HTML pages scanned: {report['summary']['html_pages_scanned']}",
        f"- Findings: {report['summary']['findings']}",
        f"- High priority: {report['summary']['high_priority']}",
        f"- Medium priority: {report['summary']['medium_priority']}",
        f"- Low priority: {report['summary']['low_priority']}",
        "",
        "## Findings",
        "",
        "| Priority | URL | Issue | Reason | Next review |",
        "|---|---|---|---|---|",
    ]
    for finding in findings:
        lines.append(
            f"| {finding.priority} | {finding.url} | {finding.issue_type} | {finding.reason} | {finding.recommended_review} |"
        )
    if not findings:
        lines.append("| none | none | none | No issues found. | No review needed. |")
    lines.extend(
        [
            "",
            "## Notes",
            "",
            "- This audit is read-only. It reviews exported Tag coverage rows and optional mirrored HTML only.",
            "- Pages that are low traffic, redirecting, or duplicated by case or trailing slash often need Tag Assistant verification before anyone edits site code.",
        ]
    )
    markdown_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    config = load_config(args.config)
    rows = load_rows(args.coverage_csv, config)
    html_signals = load_html_signals(args.html_root, config)
    report = audit_rows(rows, html_signals, config, args.as_of_date)
    write_outputs(report, args.output_dir)

    if args.dry_run:
        print(
            "Scanned "
            f"{report['summary']['coverage_rows']} coverage rows and "
            f"{report['summary']['html_pages_scanned']} HTML files; surfaced "
            f"{report['summary']['findings']} findings."
        )
        for priority in ("high", "medium", "low"):
            print(f"{priority}: {report['summary'][f'{priority}_priority']}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
