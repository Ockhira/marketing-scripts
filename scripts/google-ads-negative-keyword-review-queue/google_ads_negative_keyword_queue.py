#!/usr/bin/env python3
"""Build a read-only negative-keyword review queue from a Google Ads CSV export."""

from __future__ import annotations

import argparse
import csv
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any


def _normalize_header(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", value.strip().lower())


HEADER_ALIASES = {
    "searchterm": "search_term",
    "searchterms": "search_term",
    "campaign": "campaign",
    "campaignname": "campaign",
    "adgroup": "ad_group",
    "adgroupname": "ad_group",
    "keyword": "keyword",
    "matchtype": "match_type",
    "matchtypekeyword": "match_type",
    "impressions": "impressions",
    "clicks": "clicks",
    "cost": "cost",
    "costmicros": "cost_micros",
    "conversions": "conversions",
}


def _parse_float(value: str | None) -> float:
    if value is None:
        return 0.0
    cleaned = value.strip()
    if not cleaned:
        return 0.0
    cleaned = cleaned.replace(",", "")
    cleaned = re.sub(r"[^0-9.\-]", "", cleaned)
    return float(cleaned or 0.0)


def _compile_term_pattern(term: str) -> re.Pattern[str]:
    escaped = re.escape(term.strip().lower())
    if re.search(r"\w\s+\w", term):
        return re.compile(rf"(?<!\w){escaped}(?!\w)")
    return re.compile(rf"(?<!\w){escaped}(?!\w)")


@dataclass(frozen=True)
class Config:
    lookback_days: int
    max_recommendations: int
    min_cost_no_conversion: float
    min_clicks_no_conversion: int
    min_impressions_low_ctr: int
    low_ctr_threshold: float
    blocked_tokens: list[str]
    competitor_tokens: list[str]
    exact_negative_terms: list[str]
    default_scope: str

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> "Config":
        thresholds = raw.get("thresholds", {})
        return cls(
            lookback_days=int(raw.get("lookback_days", 30)),
            max_recommendations=int(raw.get("max_recommendations", 50)),
            min_cost_no_conversion=float(thresholds.get("min_cost_no_conversion", 25.0)),
            min_clicks_no_conversion=int(thresholds.get("min_clicks_no_conversion", 6)),
            min_impressions_low_ctr=int(thresholds.get("min_impressions_low_ctr", 80)),
            low_ctr_threshold=float(thresholds.get("low_ctr_threshold", 0.03)),
            blocked_tokens=list(raw.get("blocked_tokens", [])),
            competitor_tokens=list(raw.get("competitor_tokens", [])),
            exact_negative_terms=list(raw.get("exact_negative_terms", [])),
            default_scope=str(raw.get("default_scope", "campaign")),
        )


@dataclass(frozen=True)
class SearchTermRow:
    search_term: str
    campaign: str
    ad_group: str
    keyword: str
    match_type: str
    impressions: int
    clicks: int
    cost: float
    conversions: float

    @property
    def ctr(self) -> float:
        return (self.clicks / self.impressions) if self.impressions else 0.0


@dataclass(frozen=True)
class Recommendation:
    search_term: str
    campaign: str
    ad_group: str
    keyword: str
    match_type: str
    impressions: int
    clicks: int
    cost: float
    conversions: float
    ctr: float
    matched_tokens: list[str]
    reasons: list[str]
    suggested_match_type: str
    suggested_scope: str
    confidence: str
    review_action: str


def load_config(path: Path) -> Config:
    with path.open() as handle:
        return Config.from_dict(json.load(handle))


def read_rows(path: Path) -> list[SearchTermRow]:
    rows: list[SearchTermRow] = []
    with path.open(newline="") as handle:
        reader = csv.DictReader(handle)
        mapped_headers = {
            header: HEADER_ALIASES.get(_normalize_header(header), _normalize_header(header))
            for header in (reader.fieldnames or [])
        }
        required = {"search_term", "campaign", "ad_group", "impressions", "clicks"}
        if not required.issubset(set(mapped_headers.values())):
            missing = ", ".join(sorted(required - set(mapped_headers.values())))
            raise ValueError(f"Missing required CSV columns: {missing}")
        seen: set[tuple[str, str, str]] = set()
        for raw in reader:
            normalized = {
                mapped_headers[key]: value
                for key, value in raw.items()
                if key in mapped_headers
            }
            cost = _parse_float(normalized.get("cost"))
            if not cost and normalized.get("cost_micros"):
                cost = _parse_float(normalized["cost_micros"]) / 1_000_000
            row = SearchTermRow(
                search_term=(normalized.get("search_term") or "").strip(),
                campaign=(normalized.get("campaign") or "").strip(),
                ad_group=(normalized.get("ad_group") or "").strip(),
                keyword=(normalized.get("keyword") or "").strip(),
                match_type=(normalized.get("match_type") or "").strip(),
                impressions=int(_parse_float(normalized.get("impressions"))),
                clicks=int(_parse_float(normalized.get("clicks"))),
                cost=cost,
                conversions=_parse_float(normalized.get("conversions")),
            )
            dedupe_key = (row.search_term.lower(), row.campaign.lower(), row.ad_group.lower())
            if dedupe_key in seen:
                continue
            seen.add(dedupe_key)
            rows.append(row)
    return rows


def evaluate_rows(rows: list[SearchTermRow], config: Config) -> list[Recommendation]:
    blocked_patterns = [(term, _compile_term_pattern(term)) for term in config.blocked_tokens]
    competitor_patterns = [(term, _compile_term_pattern(term)) for term in config.competitor_tokens]
    exact_terms = {term.strip().lower() for term in config.exact_negative_terms}
    recommendations: list[Recommendation] = []

    for row in rows:
        term = row.search_term.lower()
        matched_tokens = [name for name, pattern in blocked_patterns if pattern.search(term)]
        competitor_hits = [name for name, pattern in competitor_patterns if pattern.search(term)]
        reasons: list[str] = []
        suggested_match_type = ""
        confidence = "low"

        if term in exact_terms:
            reasons.append("exact_negative_list_match")
            suggested_match_type = "exact"
            confidence = "high"

        if matched_tokens:
            reasons.append("blocked_token_match")
            suggested_match_type = suggested_match_type or "phrase"
            confidence = "high" if row.cost >= config.min_cost_no_conversion else "medium"

        if competitor_hits:
            matched_tokens.extend(token for token in competitor_hits if token not in matched_tokens)
            reasons.append("competitor_token_match")
            suggested_match_type = suggested_match_type or "phrase"
            confidence = "high"

        if row.conversions <= 0 and row.cost >= config.min_cost_no_conversion:
            reasons.append("high_cost_no_conversion")
            if confidence == "low":
                confidence = "medium"

        if row.conversions <= 0 and row.clicks >= config.min_clicks_no_conversion:
            reasons.append("high_click_no_conversion")
            if confidence == "low":
                confidence = "medium"

        if (
            row.conversions <= 0
            and row.impressions >= config.min_impressions_low_ctr
            and row.ctr <= config.low_ctr_threshold
        ):
            reasons.append("low_ctr_no_conversion")
            if confidence == "low":
                confidence = "medium"

        if not reasons:
            continue

        recommendations.append(
            Recommendation(
                search_term=row.search_term,
                campaign=row.campaign,
                ad_group=row.ad_group,
                keyword=row.keyword,
                match_type=row.match_type,
                impressions=row.impressions,
                clicks=row.clicks,
                cost=row.cost,
                conversions=row.conversions,
                ctr=row.ctr,
                matched_tokens=sorted(set(matched_tokens)),
                reasons=reasons,
                suggested_match_type=suggested_match_type or "review",
                suggested_scope=config.default_scope,
                confidence=confidence,
                review_action="human-review-required",
            )
        )

    recommendations.sort(
        key=lambda item: (
            {"high": 0, "medium": 1, "low": 2}[item.confidence],
            -item.cost,
            -item.clicks,
        )
    )
    return recommendations[: config.max_recommendations]


def write_queue(path: Path, recommendations: list[Recommendation]) -> None:
    fields = [
        "search_term",
        "campaign",
        "ad_group",
        "keyword",
        "match_type",
        "impressions",
        "clicks",
        "cost",
        "conversions",
        "ctr",
        "matched_tokens",
        "reasons",
        "suggested_match_type",
        "suggested_scope",
        "confidence",
        "review_action",
    ]
    with path.open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for item in recommendations:
            writer.writerow(
                {
                    "search_term": item.search_term,
                    "campaign": item.campaign,
                    "ad_group": item.ad_group,
                    "keyword": item.keyword,
                    "match_type": item.match_type,
                    "impressions": item.impressions,
                    "clicks": item.clicks,
                    "cost": f"{item.cost:.2f}",
                    "conversions": f"{item.conversions:.2f}",
                    "ctr": f"{item.ctr:.4f}",
                    "matched_tokens": "; ".join(item.matched_tokens),
                    "reasons": "; ".join(item.reasons),
                    "suggested_match_type": item.suggested_match_type,
                    "suggested_scope": item.suggested_scope,
                    "confidence": item.confidence,
                    "review_action": item.review_action,
                }
            )


def build_summary(recommendations: list[Recommendation], config: Config, input_path: Path) -> dict[str, Any]:
    flagged_cost = round(sum(item.cost for item in recommendations), 2)
    flagged_clicks = sum(item.clicks for item in recommendations)
    by_reason: dict[str, int] = {}
    for item in recommendations:
        for reason in item.reasons:
            by_reason[reason] = by_reason.get(reason, 0) + 1
    return {
        "input_file": str(input_path),
        "lookback_days": config.lookback_days,
        "recommendation_count": len(recommendations),
        "flagged_cost": flagged_cost,
        "flagged_clicks": flagged_clicks,
        "reasons": by_reason,
        "safety_boundary": (
            "The script reads a Google Ads search terms export, applies bounded review rules, "
            "and writes a local review queue. It never calls Google Ads APIs or mutates a live account."
        ),
    }


def write_summary_files(output_dir: Path, summary: dict[str, Any]) -> None:
    (output_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    lines = [
        "# Dry-Run Summary",
        "",
        f"- Input file: `{summary['input_file']}`",
        f"- Lookback days expected in export: `{summary['lookback_days']}`",
        f"- Recommendations: `{summary['recommendation_count']}`",
        f"- Flagged cost in fixture: `{summary['flagged_cost']:.2f}`",
        f"- Flagged clicks in fixture: `{summary['flagged_clicks']}`",
        "- Safety boundary: "
        + summary["safety_boundary"],
        "",
        "## Reasons",
    ]
    for reason, count in sorted(summary["reasons"].items()):
        lines.append(f"- `{reason}`: {count}")
    (output_dir / "dry-run-summary.md").write_text("\n".join(lines) + "\n")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path, help="Google Ads search terms CSV export")
    parser.add_argument("--config", required=True, type=Path, help="JSON config file")
    parser.add_argument("--output-dir", required=True, type=Path, help="Folder for local outputs")
    parser.add_argument("--dry-run", action="store_true", help="Label outputs as a safe dry run")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    config = load_config(args.config)
    rows = read_rows(args.input)
    recommendations = evaluate_rows(rows, config)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    queue_path = args.output_dir / "negative-keyword-review-queue.csv"
    write_queue(queue_path, recommendations)
    summary = build_summary(recommendations, config, args.input)
    summary["run_mode"] = "dry-run" if args.dry_run else "local-run"
    write_summary_files(args.output_dir, summary)
    print(f"Wrote {len(recommendations)} recommendations to {queue_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
