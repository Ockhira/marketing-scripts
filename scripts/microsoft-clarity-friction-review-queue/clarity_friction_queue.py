#!/usr/bin/env python3
"""Turn a saved Microsoft Clarity URL export into a review-only friction queue."""

from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path

METRICS = {
    "DeadClickCount": "dead_click_pct",
    "RageClickCount": "rage_click_pct",
    "QuickbackClick": "quickback_pct",
    "ScriptErrorCount": "script_error_pct",
    "ErrorClickCount": "error_click_pct",
}
WEIGHTS = {"dead_click_pct": 1.0, "rage_click_pct": 2.0, "quickback_pct": 1.0,
           "script_error_pct": 2.0, "error_click_pct": 2.0}
FIELDNAMES = ["priority", "url", "human_sessions", *METRICS.values(), "score", "review_reason"]


def number(value, field):
    try:
        return float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"invalid numeric value for {field}: {value!r}") from exc


def row_url(row):
    for key in ("Url", "URL", "url"):
        if row.get(key):
            return str(row[key])
    raise ValueError("URL dimension missing; export with dimension1=URL")


def build_queue(payload, min_sessions=20, min_score=2.0, max_rows=100):
    if not isinstance(payload, list):
        raise ValueError("expected a list of Clarity metric objects")
    pages = {}
    seen = set()
    for metric in payload:
        name = metric.get("metricName")
        info = metric.get("information")
        if not isinstance(info, list):
            raise ValueError(f"metric {name!r} has no information list")
        if name == "Traffic":
            seen.add(name)
            for item in info:
                url = row_url(item)
                total = number(item.get("totalSessionCount", 0), "totalSessionCount")
                bots = number(item.get("totalBotSessionCount", 0), "totalBotSessionCount")
                pages.setdefault(url, {})["human_sessions"] = max(0, int(total - bots))
        elif name in METRICS:
            seen.add(name)
            field = METRICS[name]
            for item in info:
                url = row_url(item)
                pages.setdefault(url, {})[field] = number(
                    item.get("sessionsWithMetricPercentage", 0), "sessionsWithMetricPercentage"
                )
    missing = {"Traffic", *METRICS} - seen
    if missing:
        raise ValueError("missing required metrics: " + ", ".join(sorted(missing)))

    queue = []
    for url, values in pages.items():
        sessions = int(values.get("human_sessions", 0))
        rates = {field: float(values.get(field, 0)) for field in METRICS.values()}
        score = round(sum(rates[k] * WEIGHTS[k] for k in rates), 2)
        if sessions < min_sessions or score < min_score:
            continue
        reasons = [k.removesuffix("_pct") for k, v in rates.items() if v > 0]
        queue.append({"url": url, "human_sessions": sessions, **rates, "score": score,
                      "review_reason": "; ".join(reasons)})
    queue.sort(key=lambda x: (-x["score"], -x["human_sessions"], x["url"]))
    for i, item in enumerate(queue[:max_rows], 1):
        item["priority"] = i
    return queue[:max_rows]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Saved Clarity API JSON response")
    parser.add_argument("--output", type=Path, default=Path("clarity-friction-queue.csv"))
    parser.add_argument("--min-sessions", type=int, default=20)
    parser.add_argument("--min-score", type=float, default=2.0)
    parser.add_argument("--max-rows", type=int, default=100)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    if args.min_sessions < 1 or args.min_score < 0 or args.max_rows < 1:
        parser.error("thresholds and max rows must be positive")
    queue = build_queue(json.loads(args.input.read_text()), args.min_sessions,
                        args.min_score, args.max_rows)
    print(f"review_rows={len(queue)} dry_run={str(args.dry_run).lower()}")
    if args.dry_run:
        for row in queue[:5]:
            print(f"{row['priority']}\t{row['score']}\t{row['url']}")
        return 0
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=FIELDNAMES)
        writer.writeheader()
        writer.writerows(queue)
    print(f"wrote={args.output}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        raise SystemExit(2)
