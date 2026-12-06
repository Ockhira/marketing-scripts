#!/usr/bin/env python3
"""Build a read-only Shopify Markets hreflang and canonical audit from local HTML exports."""

from __future__ import annotations

import argparse
import csv
import json
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
from datetime import date, datetime
from html.parser import HTMLParser
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple
from urllib.parse import urlsplit, urlunsplit


DEFAULT_CONFIG = {
    "base_url": "https://example.com",
    "expected_x_default": True,
    "warn_identical_metadata": True,
    "exclude_dirs": [],
    "high_priority_score": 80,
    "medium_priority_score": 60,
}


@dataclass(frozen=True)
class PageRecord:
    file_path: str
    source_file: str
    observed_url: str
    html_lang: str
    title: str
    meta_description: str
    canonical_urls: Tuple[str, ...]
    hreflang_links: Tuple[Tuple[str, str], ...]


@dataclass(frozen=True)
class Finding:
    priority: str
    score: int
    issue_type: str
    page_url: str
    canonical_url: str
    html_lang: str
    title: str
    reason: str
    recommended_review: str
    source_file: str


class ShopifyHtmlParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.html_lang = ""
        self.title = ""
        self.meta_description = ""
        self.canonical_urls: List[str] = []
        self.hreflang_links: List[Tuple[str, str]] = []
        self._in_title = False
        self._title_chunks: List[str] = []

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        attr_map = {name.lower(): (value or "").strip() for name, value in attrs}
        if tag == "html":
            self.html_lang = normalize_hreflang(attr_map.get("lang", ""))
        elif tag == "title":
            self._in_title = True
        elif tag == "meta" and attr_map.get("name", "").lower() == "description":
            self.meta_description = attr_map.get("content", "").strip()
        elif tag == "link":
            rel_values = {piece.strip().lower() for piece in attr_map.get("rel", "").split() if piece.strip()}
            href = attr_map.get("href", "")
            if "canonical" in rel_values and href:
                self.canonical_urls.append(href)
            if "alternate" in rel_values and href and attr_map.get("hreflang"):
                self.hreflang_links.append((normalize_hreflang(attr_map["hreflang"]), href))

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self._in_title = False
            self.title = "".join(self._title_chunks).strip()
            self._title_chunks.clear()

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self._title_chunks.append(data)


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Read a local HTML export that mirrors Shopify storefront URLs and build a "
            "review queue for hreflang, canonical, and localized metadata conflicts."
        )
    )
    parser.add_argument(
        "--html-root",
        type=Path,
        required=True,
        help="Directory containing local HTML files from a crawl or export.",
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
        help="Print a short queue summary after writing the outputs.",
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
    return " ".join(value.strip().split()).lower()


def normalize_hreflang(value: str) -> str:
    return value.strip().lower().replace("_", "-")


def normalize_url(raw_url: str) -> str:
    if not raw_url:
        return ""
    parts = urlsplit(raw_url.strip())
    path = parts.path or "/"
    if path != "/":
        path = path.rstrip("/")
    normalized = urlunsplit((parts.scheme.lower(), parts.netloc.lower(), path, "", ""))
    return normalized


def relative_path_to_url(base_url: str, relative_path: Path) -> str:
    pieces = list(relative_path.parts)
    if pieces and pieces[-1].lower() == "index.html":
        pieces = pieces[:-1]
    elif relative_path.suffix.lower() in {".html", ".htm"}:
        pieces[-1] = relative_path.stem
    path = "/".join(pieces)
    base = base_url.rstrip("/")
    if not path:
        return f"{base}/"
    return f"{base}/{path}/" if relative_path.name.lower() == "index.html" else f"{base}/{path}"


def should_skip(path: Path, exclude_dirs: Iterable[str]) -> bool:
    excluded = {item.strip().strip("/").lower() for item in exclude_dirs if item.strip()}
    return any(part.lower() in excluded for part in path.parts)


def load_pages(root: Path, config: Dict) -> List[PageRecord]:
    pages: List[PageRecord] = []
    base_url = config["base_url"]
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in {".html", ".htm"}:
            continue
        relative_path = path.relative_to(root)
        if should_skip(relative_path, config.get("exclude_dirs", [])):
            continue
        parser = ShopifyHtmlParser()
        parser.feed(path.read_text(encoding="utf-8"))
        pages.append(
            PageRecord(
                file_path=str(relative_path),
                source_file=path.name,
                observed_url=relative_path_to_url(base_url, relative_path),
                html_lang=parser.html_lang,
                title=parser.title,
                meta_description=parser.meta_description,
                canonical_urls=tuple(parser.canonical_urls),
                hreflang_links=tuple(parser.hreflang_links),
            )
        )
    return pages


def priority_for(score: int, config: Dict) -> str:
    if score >= config["high_priority_score"]:
        return "high"
    if score >= config["medium_priority_score"]:
        return "medium"
    return "low"


def add_finding(
    findings: List[Finding],
    page: PageRecord,
    config: Dict,
    score: int,
    issue_type: str,
    reason: str,
    recommended_review: str,
    canonical_url: Optional[str] = None,
) -> None:
    findings.append(
        Finding(
            priority=priority_for(score, config),
            score=score,
            issue_type=issue_type,
            page_url=page.observed_url,
            canonical_url=canonical_url or first_canonical(page),
            html_lang=page.html_lang,
            title=page.title,
            reason=reason,
            recommended_review=recommended_review,
            source_file=page.file_path,
        )
    )


def first_canonical(page: PageRecord) -> str:
    return page.canonical_urls[0] if page.canonical_urls else ""


def cluster_key(page: PageRecord) -> Tuple[str, ...]:
    alternate_urls = sorted(
        {
            normalize_url(href)
            for hreflang, href in page.hreflang_links
            if href and normalize_hreflang(hreflang) != "x-default"
        }
    )
    if alternate_urls:
        return tuple(alternate_urls)
    return (normalize_url(page.observed_url),)


def deduplicated_findings(findings: Sequence[Finding]) -> List[Finding]:
    seen = set()
    unique: List[Finding] = []
    for finding in findings:
        key = (
            finding.issue_type,
            finding.page_url,
            finding.reason,
            finding.source_file,
        )
        if key in seen:
            continue
        seen.add(key)
        unique.append(finding)
    return sorted(unique, key=lambda item: (-item.score, item.page_url, item.issue_type))


def audit_pages(pages: Sequence[PageRecord], config: Dict, as_of_date: str) -> Dict:
    findings: List[Finding] = []

    for page in pages:
        normalized_observed_url = normalize_url(page.observed_url)
        canonical_urls = [normalize_url(url) for url in page.canonical_urls if url.strip()]
        unique_canonicals = sorted(set(canonical_urls))

        if not canonical_urls:
            add_finding(
                findings,
                page,
                config,
                95,
                "missing_canonical_url",
                "The exported page does not include a canonical tag, so Shopify's preferred URL cannot be verified from the HTML snapshot.",
                "Check whether the theme still renders `canonical_url` in `layout/theme.liquid` and whether an app or template override removed it.",
            )
        elif len(page.canonical_urls) > 1 or len(unique_canonicals) > 1:
            add_finding(
                findings,
                page,
                config,
                90,
                "multiple_canonical_urls",
                f"The page exposes {len(page.canonical_urls)} canonical tags and {len(unique_canonicals)} distinct canonical destinations, which can create conflicting signals.",
                "Remove duplicate canonical output from themes or SEO apps so each page renders one self-referencing canonical.",
                canonical_url=" | ".join(unique_canonicals),
            )

        if canonical_urls and unique_canonicals[0] != normalized_observed_url:
            add_finding(
                findings,
                page,
                config,
                88,
                "canonical_not_self_referencing",
                f"The observed URL resolves to `{page.observed_url}` but the canonical points to `{unique_canonicals[0]}`. Shopify Markets expects each localized page to canonically reference itself.",
                "Review market-specific templates, translation apps, or manual canonical overrides on this page.",
                canonical_url=unique_canonicals[0],
            )

        hreflang_map: Dict[str, List[str]] = defaultdict(list)
        all_alternate_urls: List[str] = []
        for hreflang, href in page.hreflang_links:
            normalized_hreflang = normalize_hreflang(hreflang)
            normalized_href = normalize_url(href)
            if not normalized_href:
                continue
            hreflang_map[normalized_hreflang].append(normalized_href)
            all_alternate_urls.append(normalized_href)

        duplicate_codes = {
            code: urls
            for code, urls in hreflang_map.items()
            if len(urls) > 1 or len(set(urls)) > 1
        }
        for code, urls in duplicate_codes.items():
            add_finding(
                findings,
                page,
                config,
                84,
                "duplicate_hreflang_code",
                f"The hreflang code `{code}` appears multiple times with destinations: {', '.join(sorted(set(urls)))}.",
                "Keep one authoritative source of hreflang output. Mixed theme and app output is the first thing to check.",
            )

        if page.hreflang_links and config.get("expected_x_default", True) and "x-default" not in hreflang_map:
            add_finding(
                findings,
                page,
                config,
                68,
                "missing_x_default",
                "The page includes market hreflang tags but no `x-default` fallback for the primary market selector or default storefront.",
                "Confirm the default market URL is present as `x-default` on each localized page.",
            )

        if page.hreflang_links:
            normalized_alt_urls = set(all_alternate_urls)
            if normalized_observed_url not in normalized_alt_urls:
                add_finding(
                    findings,
                    page,
                    config,
                    72,
                    "page_missing_from_hreflang_cluster",
                    "The page's own observed URL does not appear in its hreflang cluster, so the cluster may be incomplete or referencing the wrong localized path.",
                    "Verify that every market version lists itself and every sibling market version in the alternate tags.",
                )

    if config.get("warn_identical_metadata", True):
        by_cluster: Dict[Tuple[str, ...], List[PageRecord]] = defaultdict(list)
        for page in pages:
            by_cluster[cluster_key(page)].append(page)

        for cluster_pages in by_cluster.values():
            if len(cluster_pages) < 2:
                continue

            title_groups: Dict[str, List[PageRecord]] = defaultdict(list)
            description_groups: Dict[str, List[PageRecord]] = defaultdict(list)
            for page in cluster_pages:
                if page.title.strip():
                    title_groups[normalize_text(page.title)].append(page)
                if page.meta_description.strip():
                    description_groups[normalize_text(page.meta_description)].append(page)

            for normalized_title, grouped_pages in title_groups.items():
                if len(grouped_pages) < 2:
                    continue
                page_list = ", ".join(sorted(page.observed_url for page in grouped_pages))
                for page in grouped_pages:
                    add_finding(
                        findings,
                        page,
                        config,
                        58,
                        "identical_title_across_market_variants",
                        f"Market variants in the same hreflang cluster share the same title: `{grouped_pages[0].title}`. Pages: {page_list}.",
                        "If these markets target different regions, localize the title so search engines have a clearer market signal.",
                    )

            for normalized_description, grouped_pages in description_groups.items():
                if len(grouped_pages) < 2:
                    continue
                page_list = ", ".join(sorted(page.observed_url for page in grouped_pages))
                for page in grouped_pages:
                    add_finding(
                        findings,
                        page,
                        config,
                        55,
                        "identical_meta_description_across_market_variants",
                        f"Market variants in the same hreflang cluster share the same meta description. Pages: {page_list}.",
                        "Localize meta descriptions when the market pages serve different regions or currencies.",
                    )

    unique_findings = deduplicated_findings(findings)
    issue_counts = Counter(item.issue_type for item in unique_findings)
    pages_with_findings = {item.page_url for item in unique_findings}
    return {
        "generated_at": datetime.utcnow().isoformat(timespec="seconds") + "Z",
        "as_of_date": as_of_date,
        "summary": {
            "pages_scanned": len(pages),
            "pages_with_findings": len(pages_with_findings),
            "finding_count": len(unique_findings),
            "issue_counts": dict(sorted(issue_counts.items())),
        },
        "findings": unique_findings,
    }


def write_reports(report: Dict, output_dir: Path) -> Dict[str, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    csv_path = output_dir / "shopify_markets_hreflang_audit.csv"
    json_path = output_dir / "shopify_markets_hreflang_audit.json"
    markdown_path = output_dir / "shopify_markets_hreflang_audit.md"

    fieldnames = [
        "priority",
        "score",
        "issue_type",
        "page_url",
        "canonical_url",
        "html_lang",
        "title",
        "reason",
        "recommended_review",
        "source_file",
    ]
    with csv_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for finding in report["findings"]:
            writer.writerow(asdict(finding))

    json_payload = {
        "generated_at": report["generated_at"],
        "as_of_date": report["as_of_date"],
        "summary": report["summary"],
        "findings": [asdict(item) for item in report["findings"]],
    }
    json_path.write_text(json.dumps(json_payload, indent=2), encoding="utf-8")

    lines = [
        "# Shopify Markets Hreflang Audit",
        "",
        f"As of date: {report['as_of_date']}",
        "",
        "## Summary",
        "",
        f"- Pages scanned: {report['summary']['pages_scanned']}",
        f"- Pages with findings: {report['summary']['pages_with_findings']}",
        f"- Findings: {report['summary']['finding_count']}",
        "",
        "## Findings by issue type",
        "",
    ]
    for issue_type, count in report["summary"]["issue_counts"].items():
        lines.append(f"- {issue_type}: {count}")

    lines.extend(["", "## Review queue", ""])
    for finding in report["findings"]:
        lines.extend(
            [
                f"### {finding.priority.upper()} · {finding.issue_type}",
                "",
                f"- Page: {finding.page_url}",
                f"- Canonical: {finding.canonical_url or '(missing)'}",
                f"- Source file: {finding.source_file}",
                f"- Reason: {finding.reason}",
                f"- Recommended review: {finding.recommended_review}",
                "",
            ]
        )
    markdown_path.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")

    return {"csv": csv_path, "json": json_path, "markdown": markdown_path}


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    config = load_config(args.config)
    pages = load_pages(args.html_root, config)
    report = audit_pages(pages, config, args.as_of_date)
    paths = write_reports(report, args.output_dir)

    if args.dry_run:
        print(
            json.dumps(
                {
                    "summary": report["summary"],
                    "outputs": {name: str(path) for name, path in paths.items()},
                },
                indent=2,
            )
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
