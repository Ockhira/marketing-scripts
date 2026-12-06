#!/usr/bin/env python3

import argparse
import csv
import json
from dataclasses import asdict, dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple


DEFAULT_CONFIG = {
    "high_priority_score": 85,
    "medium_priority_score": 60,
    "duplicate_event_count_threshold": 2,
    "revenue_mismatch_tolerance": 1.0,
    "max_pairing_day_difference": 1,
}

SHOPIFY_REQUIRED_COLUMNS = ["Name", "Created at", "Total", "Currency"]
GA4_TRANSACTION_ID_ALIASES = ["Transaction ID", "transaction_id", "transaction id"]
GA4_REVENUE_ALIASES = [
    "Purchase revenue",
    "purchase_revenue",
    "purchase revenue",
    "Total revenue",
    "total_revenue",
]
GA4_EVENT_COUNT_ALIASES = ["Event count", "event_count", "event count", "Purchases", "purchases"]
GA4_DATE_ALIASES = ["Date", "date"]
GA4_CURRENCY_ALIASES = ["Currency", "currency"]


@dataclass
class ShopifyOrder:
    normalized_id: str
    order_name: str
    created_at: str
    created_date: Optional[date]
    total: float
    currency: str
    line_item_rows: int = 0


@dataclass
class GA4TransactionGroup:
    normalized_id: str
    transaction_id: str
    total_revenue: float
    total_event_count: int
    currency: str
    first_date: Optional[date]
    row_count: int = 0


@dataclass
class Finding:
    finding_type: str
    priority: str
    score: int
    ga4_transaction_id: str
    shopify_order_name: str
    ga4_revenue: str
    shopify_total: str
    delta: str
    reason: str
    recommended_review: str
    confidence: str


def load_config(path: Optional[Path]) -> Dict[str, float]:
    config = DEFAULT_CONFIG.copy()
    if not path:
        return config
    payload = json.loads(path.read_text())
    config.update(payload)
    return config


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Reconcile Shopify order exports against GA4 purchase exports without touching live systems."
    )
    parser.add_argument("--shopify-orders", required=True, type=Path, help="Path to a Shopify orders CSV export.")
    parser.add_argument("--ga4-purchases", required=True, type=Path, help="Path to a GA4 purchase export CSV.")
    parser.add_argument("--output-dir", required=True, type=Path, help="Directory for CSV, Markdown, and JSON reports.")
    parser.add_argument("--config", type=Path, help="Optional JSON config that overrides scoring thresholds.")
    parser.add_argument("--dry-run", action="store_true", help="Label outputs as a safe local dry run.")
    return parser.parse_args()


def normalize_id(value: str) -> str:
    return value.strip().lstrip("#").replace(" ", "").upper()


def parse_float(value: str) -> float:
    cleaned = (value or "").strip().replace(",", "")
    if not cleaned:
        return 0.0
    return float(cleaned)


def parse_int(value: str) -> int:
    cleaned = (value or "").strip()
    if not cleaned:
        return 0
    return int(float(cleaned))


def parse_date(value: str) -> Optional[date]:
    raw = (value or "").strip()
    if not raw:
        return None
    formats = [
        "%Y-%m-%d",
        "%Y%m%d",
        "%Y-%m-%d %H:%M:%S %z",
        "%Y-%m-%d %H:%M:%S",
        "%m/%d/%Y",
    ]
    for fmt in formats:
        try:
            return datetime.strptime(raw, fmt).date()
        except ValueError:
            continue
    return None


def resolve_column(row: Dict[str, str], aliases: Iterable[str]) -> str:
    for alias in aliases:
        if alias in row:
            return row[alias]
    return ""


def require_columns(fieldnames: List[str], required_columns: List[str]) -> None:
    missing = [column for column in required_columns if column not in fieldnames]
    if missing:
        raise ValueError(f"Missing required columns: {', '.join(missing)}")


def read_shopify_orders(path: Path) -> Dict[str, ShopifyOrder]:
    with path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames is None:
            raise ValueError("Shopify CSV has no header row.")
        require_columns(reader.fieldnames, SHOPIFY_REQUIRED_COLUMNS)
        orders: Dict[str, ShopifyOrder] = {}
        for row in reader:
            order_name = row["Name"].strip()
            normalized_id = normalize_id(order_name)
            if not normalized_id:
                continue
            if normalized_id not in orders:
                orders[normalized_id] = ShopifyOrder(
                    normalized_id=normalized_id,
                    order_name=order_name,
                    created_at=row["Created at"].strip(),
                    created_date=parse_date(row["Created at"]),
                    total=parse_float(row["Total"]),
                    currency=row["Currency"].strip() or "UNKNOWN",
                    line_item_rows=0,
                )
            orders[normalized_id].line_item_rows += 1
    return orders


def read_ga4_groups(path: Path) -> Dict[str, GA4TransactionGroup]:
    with path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames is None:
            raise ValueError("GA4 CSV has no header row.")
        groups: Dict[str, GA4TransactionGroup] = {}
        for row in reader:
            transaction_id = resolve_column(row, GA4_TRANSACTION_ID_ALIASES).strip()
            normalized_id = normalize_id(transaction_id)
            if not normalized_id:
                continue
            revenue = parse_float(resolve_column(row, GA4_REVENUE_ALIASES))
            event_count = parse_int(resolve_column(row, GA4_EVENT_COUNT_ALIASES)) or 1
            row_date = parse_date(resolve_column(row, GA4_DATE_ALIASES))
            currency = resolve_column(row, GA4_CURRENCY_ALIASES).strip() or "UNKNOWN"
            if normalized_id not in groups:
                groups[normalized_id] = GA4TransactionGroup(
                    normalized_id=normalized_id,
                    transaction_id=transaction_id,
                    total_revenue=0.0,
                    total_event_count=0,
                    currency=currency,
                    first_date=row_date,
                    row_count=0,
                )
            group = groups[normalized_id]
            group.total_revenue += revenue
            group.total_event_count += event_count
            group.row_count += 1
            if group.first_date is None or (row_date is not None and row_date < group.first_date):
                group.first_date = row_date
    return groups


def days_apart(first: Optional[date], second: Optional[date]) -> Optional[int]:
    if first is None or second is None:
        return None
    return abs((first - second).days)


def priority_label(score: int, config: Dict[str, float]) -> str:
    if score >= int(config["high_priority_score"]):
        return "high"
    if score >= int(config["medium_priority_score"]):
        return "medium"
    return "low"


def build_finding(
    finding_type: str,
    base_score: int,
    ga4_transaction_id: str,
    shopify_order_name: str,
    ga4_revenue: float,
    shopify_total: float,
    reason: str,
    recommended_review: str,
    confidence: str,
    config: Dict[str, float],
) -> Finding:
    delta = ga4_revenue - shopify_total
    score = max(0, min(100, base_score))
    return Finding(
        finding_type=finding_type,
        priority=priority_label(score, config),
        score=score,
        ga4_transaction_id=ga4_transaction_id or "-",
        shopify_order_name=shopify_order_name or "-",
        ga4_revenue=f"{ga4_revenue:.2f}" if ga4_revenue else "0.00",
        shopify_total=f"{shopify_total:.2f}" if shopify_total else "0.00",
        delta=f"{delta:.2f}",
        reason=reason,
        recommended_review=recommended_review,
        confidence=confidence,
    )


def analyze(
    shopify_orders: Dict[str, ShopifyOrder],
    ga4_groups: Dict[str, GA4TransactionGroup],
    config: Dict[str, float],
) -> Tuple[List[Finding], Dict[str, object]]:
    findings: List[Finding] = []
    matched_order_ids = set()
    matched_ga4_ids = set()
    matched_group_by_order: Dict[str, GA4TransactionGroup] = {}
    tolerance = float(config["revenue_mismatch_tolerance"])
    duplicate_threshold = int(config["duplicate_event_count_threshold"])
    max_pairing_gap = int(config["max_pairing_day_difference"])

    for normalized_id, group in ga4_groups.items():
        order = shopify_orders.get(normalized_id)
        if order:
            matched_order_ids.add(normalized_id)
            matched_ga4_ids.add(normalized_id)
            matched_group_by_order[normalized_id] = group
            if group.total_event_count >= duplicate_threshold or group.row_count > 1:
                findings.append(
                    build_finding(
                        finding_type="duplicate_ga4_transaction_id",
                        base_score=96,
                        ga4_transaction_id=group.transaction_id,
                        shopify_order_name=order.order_name,
                        ga4_revenue=group.total_revenue,
                        shopify_total=order.total,
                        reason="GA4 reported the same transaction ID more than once, which usually points to duplicate purchase firing.",
                        recommended_review="Check whether Shopify's built-in Google integration and GTM or a custom customer event are both sending purchase events.",
                        confidence="high",
                        config=config,
                    )
                )
            if abs(group.total_revenue - order.total) > tolerance:
                findings.append(
                    build_finding(
                        finding_type="ga4_revenue_mismatch",
                        base_score=87,
                        ga4_transaction_id=group.transaction_id,
                        shopify_order_name=order.order_name,
                        ga4_revenue=group.total_revenue,
                        shopify_total=order.total,
                        reason="GA4 purchase revenue does not match the Shopify order total within the configured tolerance.",
                        recommended_review="Review purchase value, tax, shipping, and duplicate event logic before changing any live tag.",
                        confidence="high",
                        config=config,
                    )
                )

    for normalized_id, group in ga4_groups.items():
        if normalized_id in matched_ga4_ids:
            continue
        probable_order = None
        for order_id, order in shopify_orders.items():
            if order_id not in matched_order_ids:
                continue
            matched_group = matched_group_by_order[order_id]
            if abs(order.total - group.total_revenue) > tolerance:
                continue
            gap = days_apart(order.created_date, group.first_date)
            if gap is not None and gap > max_pairing_gap:
                continue
            if abs(matched_group.total_revenue - order.total) > tolerance:
                continue
            probable_order = order
            break

        if probable_order:
            findings.append(
                build_finding(
                    finding_type="possible_dual_tracking_duplicate",
                    base_score=93,
                    ga4_transaction_id=group.transaction_id,
                    shopify_order_name=probable_order.order_name,
                    ga4_revenue=group.total_revenue,
                    shopify_total=probable_order.total,
                    reason="A second GA4 transaction looks like the same Shopify order amount and date under a different ID, which is a common dual-tracking pattern.",
                    recommended_review="Inspect the thank-you page and customer events setup for a second purchase event path before disabling anything.",
                    confidence="medium",
                    config=config,
                )
            )
            continue

        findings.append(
            build_finding(
                finding_type="ga4_transaction_missing_in_shopify",
                base_score=81,
                ga4_transaction_id=group.transaction_id,
                shopify_order_name="",
                ga4_revenue=group.total_revenue,
                shopify_total=0.0,
                reason="GA4 contains a purchase transaction ID that does not match any Shopify order ID in the export.",
                recommended_review="Check whether GA4 is receiving checkout IDs, stale test purchases, or a secondary purchase event path.",
                confidence="medium",
                config=config,
            )
        )

    for normalized_id, order in shopify_orders.items():
        if normalized_id in matched_order_ids:
            continue
        findings.append(
            build_finding(
                finding_type="shopify_order_missing_in_ga4",
                base_score=89,
                ga4_transaction_id="",
                shopify_order_name=order.order_name,
                ga4_revenue=0.0,
                shopify_total=order.total,
                reason="A paid Shopify order has no matching GA4 purchase transaction ID in the export.",
                recommended_review="Check whether the purchase event is missing on the thank-you page, blocked by consent, or delayed out of the export window.",
                confidence="high",
                config=config,
            )
        )

    findings.sort(key=lambda item: item.score, reverse=True)
    counts_by_type: Dict[str, int] = {}
    counts_by_priority: Dict[str, int] = {}
    for finding in findings:
        counts_by_type[finding.finding_type] = counts_by_type.get(finding.finding_type, 0) + 1
        counts_by_priority[finding.priority] = counts_by_priority.get(finding.priority, 0) + 1

    summary = {
        "shopify_orders_reviewed": len(shopify_orders),
        "ga4_transaction_groups_reviewed": len(ga4_groups),
        "findings_written": len(findings),
        "counts_by_type": counts_by_type,
        "counts_by_priority": counts_by_priority,
        "top_transaction_ids": [finding.ga4_transaction_id for finding in findings[:5] if finding.ga4_transaction_id != "-"],
    }
    return findings, summary


def write_outputs(output_dir: Path, findings: List[Finding], summary: Dict[str, object], dry_run: bool) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    csv_path = output_dir / "shopify-ga4-reconciliation-queue.csv"
    md_path = output_dir / "shopify-ga4-reconciliation-queue.md"
    json_path = output_dir / "summary.json"

    with csv_path.open("w", newline="", encoding="utf-8") as handle:
        fieldnames = list(asdict(findings[0]).keys()) if findings else list(asdict(build_finding("", 0, "", "", 0.0, 0.0, "", "", "", DEFAULT_CONFIG)).keys())
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for finding in findings:
            writer.writerow(asdict(finding))

    lines = [
        "# Shopify to GA4 Purchase Reconciliation Queue",
        "",
        f"Dry run: {'yes' if dry_run else 'no'}",
        "",
        "## Summary",
        "",
        f"- Shopify orders reviewed: {summary['shopify_orders_reviewed']}",
        f"- GA4 transaction groups reviewed: {summary['ga4_transaction_groups_reviewed']}",
        f"- Findings written: {summary['findings_written']}",
        "",
        "## Priority mix",
        "",
    ]
    for priority, count in sorted(summary["counts_by_priority"].items()):
        lines.append(f"- {priority}: {count}")
    lines.extend(["", "## Findings", "", "| Priority | Type | GA4 transaction ID | Shopify order | Delta | Why it was flagged | Recommended review |", "|---|---|---|---|---:|---|---|"])
    for finding in findings:
        lines.append(
            f"| {finding.priority} | {finding.finding_type} | {finding.ga4_transaction_id} | {finding.shopify_order_name} | {finding.delta} | {finding.reason} | {finding.recommended_review} |"
        )
    md_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    payload = dict(summary)
    payload["dry_run"] = dry_run
    payload["findings"] = [asdict(finding) for finding in findings]
    json_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    args = parse_args()
    config = load_config(args.config)
    shopify_orders = read_shopify_orders(args.shopify_orders)
    ga4_groups = read_ga4_groups(args.ga4_purchases)
    findings, summary = analyze(shopify_orders, ga4_groups, config)
    write_outputs(args.output_dir, findings, summary, dry_run=args.dry_run)
    print(
        f"Wrote {summary['findings_written']} findings from {summary['shopify_orders_reviewed']} Shopify orders and {summary['ga4_transaction_groups_reviewed']} GA4 transaction groups."
    )


if __name__ == "__main__":
    main()
