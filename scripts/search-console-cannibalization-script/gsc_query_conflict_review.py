#!/usr/bin/env python3
"""Build a review queue for likely Search Console query conflicts.

The script reads a local CSV export of query/page rows, scores cases where
multiple URLs earn meaningful visibility for the same query, and writes a
review queue as CSV plus Markdown.
"""

from __future__ import annotations

import argparse
import csv
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, List, Sequence


DEFAULT_CONFIG = {
    "min_query_impressions": 40,
    "min_page_impressions": 15,
    "min_pages_per_query": 2,
    "max_position_gap": 8.0,
    "secondary_impression_share_min": 0.18,
    "secondary_click_share_min": 0.10,
    "min_conflict_score": 55,
    "brand_terms": [],
    "ignore_query_regexes": [],
    "ignore_page_regexes": [],
    "max_results": 50,
}

FIELD_ALIASES = {
    "query": ["query", "top queries", "queries", "search query"],
    "page": ["page", "top pages", "url", "landing page"],
    "clicks": ["clicks", "web clicks"],
    "impressions": ["impressions", "web impressions"],
    "ctr": ["ctr", "site ctr", "web ctr"],
    "position": ["position", "average position", "avg position", "site position"],
}


def normalize_header(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", value.strip().lower()).strip()


def parse_number(raw: str) -> float:
    cleaned = raw.strip().replace(",", "")
    if not cleaned:
        return 0.0
    if cleaned.endswith("%"):
        return float(cleaned[:-1]) / 100.0
    return float(cleaned)


@dataclass
class Row:
    query: str
    page: str
    clicks: float
    impressions: float
    ctr: float
    position: float


@dataclass
class PageMetrics:
    page: str
    clicks: float = 0.0
    impressions: float = 0.0
    weighted_position_total: float = 0.0

    @property
    def avg_position(self) -> float:
        if self.impressions <= 0:
            return 0.0
        return self.weighted_position_total / self.impressions

    def absorb(self, row: Row) -> None:
        self.clicks += row.clicks
        self.impressions += row.impressions
        self.weighted_position_total += row.position * row.impressions


@dataclass
class QueryConflict:
    query: str
    total_clicks: float
    total_impressions: float
    qualifying_pages: List[PageMetrics]
    score: int
    position_gap: float
    secondary_impression_share: float
    secondary_click_share: float
    recommendation: str
    reason: str

    @property
    def top_page(self) -> PageMetrics:
        return self.qualifying_pages[0]

    @property
    def second_page(self) -> PageMetrics:
        return self.qualifying_pages[1]


def load_config(path: Path | None) -> dict:
    config = dict(DEFAULT_CONFIG)
    if path is None:
        return config
    payload = json.loads(path.read_text())
    config.update(payload)
    return config


def resolve_headers(fieldnames: Sequence[str]) -> Dict[str, str]:
    normalized = {normalize_header(name): name for name in fieldnames}
    resolved = {}
    for canonical, options in FIELD_ALIASES.items():
        for option in options:
            key = normalize_header(option)
            if key in normalized:
                resolved[canonical] = normalized[key]
                break
        if canonical not in resolved:
            raise ValueError(f"Missing required column for '{canonical}'.")
    return resolved


def compile_patterns(patterns: Iterable[str]) -> List[re.Pattern[str]]:
    return [re.compile(pattern, re.IGNORECASE) for pattern in patterns]


def matches_any(value: str, patterns: Sequence[re.Pattern[str]]) -> bool:
    return any(pattern.search(value) for pattern in patterns)


def load_rows(csv_path: Path, config: dict) -> List[Row]:
    ignore_query_patterns = compile_patterns(config["ignore_query_regexes"])
    ignore_page_patterns = compile_patterns(config["ignore_page_regexes"])
    brand_terms = [term.lower().strip() for term in config["brand_terms"] if term.strip()]

    with csv_path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames:
            raise ValueError("Input CSV has no header row.")
        headers = resolve_headers(reader.fieldnames)
        rows = []
        for raw_row in reader:
            query = (raw_row.get(headers["query"]) or "").strip()
            page = (raw_row.get(headers["page"]) or "").strip()
            if not query or not page:
                continue
            normalized_query = query.lower()
            if brand_terms and any(term in normalized_query for term in brand_terms):
                continue
            if matches_any(query, ignore_query_patterns) or matches_any(page, ignore_page_patterns):
                continue
            clicks = parse_number(raw_row.get(headers["clicks"], "0"))
            impressions = parse_number(raw_row.get(headers["impressions"], "0"))
            ctr = parse_number(raw_row.get(headers["ctr"], "0"))
            position = parse_number(raw_row.get(headers["position"], "0"))
            if ctr == 0.0 and impressions > 0:
                ctr = clicks / impressions
            rows.append(
                Row(
                    query=query,
                    page=page,
                    clicks=clicks,
                    impressions=impressions,
                    ctr=ctr,
                    position=position,
                )
            )
    return rows


def build_conflicts(rows: Sequence[Row], config: dict) -> List[QueryConflict]:
    grouped: Dict[str, Dict[str, PageMetrics]] = {}
    canonical_queries: Dict[str, str] = {}
    for row in rows:
        query_key = row.query.casefold()
        canonical_queries.setdefault(query_key, row.query)
        pages = grouped.setdefault(query_key, {})
        metric = pages.setdefault(row.page, PageMetrics(page=row.page))
        metric.absorb(row)

    conflicts: List[QueryConflict] = []
    for query_key, pages in grouped.items():
        total_impressions = sum(page.impressions for page in pages.values())
        total_clicks = sum(page.clicks for page in pages.values())
        if total_impressions < config["min_query_impressions"]:
            continue
        qualifying_pages = [
            page for page in pages.values() if page.impressions >= config["min_page_impressions"]
        ]
        qualifying_pages.sort(key=lambda item: (item.impressions, item.clicks), reverse=True)
        if len(qualifying_pages) < config["min_pages_per_query"]:
            continue

        top_page = qualifying_pages[0]
        second_page = qualifying_pages[1]
        top_impression_share = top_page.impressions / total_impressions if total_impressions else 0.0
        second_impression_share = (
            second_page.impressions / total_impressions if total_impressions else 0.0
        )
        second_click_share = second_page.clicks / total_clicks if total_clicks else 0.0
        position_gap = abs(top_page.avg_position - second_page.avg_position)

        score = score_conflict(
            total_impressions=total_impressions,
            top_impression_share=top_impression_share,
            second_impression_share=second_impression_share,
            second_click_share=second_click_share,
            position_gap=position_gap,
            qualifying_page_count=len(qualifying_pages),
            config=config,
        )
        if score < config["min_conflict_score"]:
            continue

        recommendation = recommend_action(top_page, second_page, position_gap)
        reason = build_reason(
            qualifying_pages=qualifying_pages,
            total_impressions=total_impressions,
            second_impression_share=second_impression_share,
            second_click_share=second_click_share,
            position_gap=position_gap,
        )
        conflicts.append(
            QueryConflict(
                query=canonical_queries[query_key],
                total_clicks=total_clicks,
                total_impressions=total_impressions,
                qualifying_pages=qualifying_pages,
                score=score,
                position_gap=position_gap,
                secondary_impression_share=second_impression_share,
                secondary_click_share=second_click_share,
                recommendation=recommendation,
                reason=reason,
            )
        )

    conflicts.sort(key=lambda item: (item.score, item.total_impressions), reverse=True)
    return conflicts[: config["max_results"]]


def score_conflict(
    *,
    total_impressions: float,
    top_impression_share: float,
    second_impression_share: float,
    second_click_share: float,
    position_gap: float,
    qualifying_page_count: int,
    config: dict,
) -> int:
    balance_score = min(
        second_impression_share / max(config["secondary_impression_share_min"], 0.01), 1.0
    ) * 25
    click_score = min(
        second_click_share / max(config["secondary_click_share_min"], 0.01), 1.0
    ) * 20
    gap_score = max(0.0, 1.0 - (position_gap / max(config["max_position_gap"], 0.1))) * 20
    page_count_score = min((qualifying_page_count - 1) / 3.0, 1.0) * 15
    volume_score = min(total_impressions / max(config["min_query_impressions"], 1), 4.0) / 4.0 * 10
    dominance_penalty = 0.0
    if top_impression_share > 0.8:
        dominance_penalty = min((top_impression_share - 0.8) * 50, 10)
    return max(0, round(balance_score + click_score + gap_score + page_count_score + volume_score - dominance_penalty))


def recommend_action(top_page: PageMetrics, second_page: PageMetrics, position_gap: float) -> str:
    if position_gap <= 2.5:
        return "Review same-intent overlap, then consolidate or re-link the weaker URL."
    if top_page.impressions >= second_page.impressions * 2:
        return "Keep the leader, then tighten internal links and on-page targeting on the runner-up."
    return "Check intent split before merging. This looks like overlap, not an automatic consolidation."


def build_reason(
    *,
    qualifying_pages: Sequence[PageMetrics],
    total_impressions: float,
    second_impression_share: float,
    second_click_share: float,
    position_gap: float,
) -> str:
    page_count = len(qualifying_pages)
    return (
        f"{page_count} pages cleared the impression floor; the second URL still holds "
        f"{second_impression_share:.0%} of impressions and {second_click_share:.0%} of clicks, "
        f"with a {position_gap:.1f} position gap."
    )


def write_csv(conflicts: Sequence[QueryConflict], output_path: Path) -> None:
    with output_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(
            [
                "query",
                "conflict_score",
                "total_impressions",
                "total_clicks",
                "qualifying_pages",
                "top_page",
                "top_page_impressions",
                "second_page",
                "second_page_impressions",
                "position_gap",
                "recommendation",
                "reason",
            ]
        )
        for conflict in conflicts:
            writer.writerow(
                [
                    conflict.query,
                    conflict.score,
                    round(conflict.total_impressions, 2),
                    round(conflict.total_clicks, 2),
                    len(conflict.qualifying_pages),
                    conflict.top_page.page,
                    round(conflict.top_page.impressions, 2),
                    conflict.second_page.page,
                    round(conflict.second_page.impressions, 2),
                    round(conflict.position_gap, 2),
                    conflict.recommendation,
                    conflict.reason,
                ]
            )


def write_markdown(conflicts: Sequence[QueryConflict], output_path: Path, config: dict, input_path: Path) -> None:
    lines = [
        "# GSC Query Conflict Review Queue",
        "",
        f"Input: `{input_path.name}`",
        "",
        "## Thresholds",
        "",
        f"- Query impressions floor: {config['min_query_impressions']}",
        f"- Page impressions floor: {config['min_page_impressions']}",
        f"- Minimum score: {config['min_conflict_score']}",
        f"- Maximum position gap for full score: {config['max_position_gap']}",
        "",
        "## Review Queue",
        "",
    ]
    if not conflicts:
        lines.extend(
            [
                "No queries crossed the review threshold.",
                "",
                "Raise the lookback window or lower the thresholds if you expected a queue.",
            ]
        )
    else:
        for index, conflict in enumerate(conflicts, 1):
            lines.extend(
                [
                    f"### {index}. {conflict.query}",
                    "",
                    f"- Conflict score: {conflict.score}",
                    f"- Total impressions: {conflict.total_impressions:.0f}",
                    f"- Total clicks: {conflict.total_clicks:.0f}",
                    f"- Top page: `{conflict.top_page.page}` ({conflict.top_page.impressions:.0f} impressions, avg pos {conflict.top_page.avg_position:.1f})",
                    f"- Second page: `{conflict.second_page.page}` ({conflict.second_page.impressions:.0f} impressions, avg pos {conflict.second_page.avg_position:.1f})",
                    f"- Why it made the queue: {conflict.reason}",
                    f"- Recommendation: {conflict.recommendation}",
                    "",
                ]
            )
    output_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path, help="Path to the Search Console CSV export.")
    parser.add_argument("--output-dir", required=True, type=Path, help="Directory for the generated reports.")
    parser.add_argument("--config", type=Path, help="Optional JSON config file.")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    config = load_config(args.config)
    rows = load_rows(args.input, config)
    conflicts = build_conflicts(rows, config)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    csv_output = args.output_dir / "query-conflict-review.csv"
    md_output = args.output_dir / "query-conflict-review.md"
    write_csv(conflicts, csv_output)
    write_markdown(conflicts, md_output, config, args.input)
    print(
        json.dumps(
            {
                "rows_loaded": len(rows),
                "queries_flagged": len(conflicts),
                "csv_output": str(csv_output),
                "markdown_output": str(md_output),
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
