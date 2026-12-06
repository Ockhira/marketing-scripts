#!/usr/bin/env python3
"""Compare two Brevo domain-level campaign exports and write a review queue."""

from __future__ import annotations

import argparse
import csv
import json
import sys
from dataclasses import dataclass
from pathlib import Path


ALIASES = {
    "domain": ("domain", "recipient_domain"),
    "sent": ("sent", "emails_sent", "delivered_and_bounced"),
    "delivered": ("delivered", "emails_delivered"),
    "soft_bounces": ("soft_bounces", "soft_bounce", "soft bounced"),
    "hard_bounces": ("hard_bounces", "hard_bounce", "hard bounced"),
}


@dataclass(frozen=True)
class DomainRow:
    domain: str
    sent: int
    delivered: int
    soft_bounces: int
    hard_bounces: int

    @property
    def delivery_rate(self) -> float:
        return self.delivered / self.sent if self.sent else 0.0

    @property
    def soft_bounce_rate(self) -> float:
        return self.soft_bounces / self.sent if self.sent else 0.0

    @property
    def hard_bounce_rate(self) -> float:
        return self.hard_bounces / self.sent if self.sent else 0.0


def normalize(value: str) -> str:
    return value.strip().lower().replace("-", "_").replace(" ", "_")


def resolve_headers(fieldnames: list[str] | None) -> dict[str, str]:
    if not fieldnames:
        raise ValueError("CSV has no header row")
    normalized = {normalize(name): name for name in fieldnames}
    resolved: dict[str, str] = {}
    for required, aliases in ALIASES.items():
        match = next((normalized[normalize(alias)] for alias in aliases if normalize(alias) in normalized), None)
        if not match:
            raise ValueError(f"missing required column: {required}")
        resolved[required] = match
    return resolved


def parse_int(raw: str, field: str, line: int) -> int:
    text = (raw or "").strip().replace(",", "")
    try:
        value = int(text)
    except ValueError as exc:
        raise ValueError(f"line {line}: {field} must be an integer") from exc
    if value < 0:
        raise ValueError(f"line {line}: {field} cannot be negative")
    return value


def load_export(path: Path) -> dict[str, DomainRow]:
    rows: dict[str, DomainRow] = {}
    with path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        headers = resolve_headers(reader.fieldnames)
        for line, raw in enumerate(reader, start=2):
            domain = (raw[headers["domain"]] or "").strip().lower()
            if not domain:
                raise ValueError(f"line {line}: domain is empty")
            if domain in rows:
                raise ValueError(f"line {line}: duplicate domain {domain}")
            row = DomainRow(
                domain=domain,
                sent=parse_int(raw[headers["sent"]], "sent", line),
                delivered=parse_int(raw[headers["delivered"]], "delivered", line),
                soft_bounces=parse_int(raw[headers["soft_bounces"]], "soft_bounces", line),
                hard_bounces=parse_int(raw[headers["hard_bounces"]], "hard_bounces", line),
            )
            if row.delivered + row.soft_bounces + row.hard_bounces > row.sent:
                raise ValueError(f"line {line}: outcomes exceed sent count for {domain}")
            rows[domain] = row
    return rows


def compare(previous: dict[str, DomainRow], current: dict[str, DomainRow], min_sent: int,
            delivery_drop_pp: float, soft_bounce_rise_pp: float,
            hard_bounce_rise_pp: float) -> list[dict[str, object]]:
    queue: list[dict[str, object]] = []
    for domain, now in current.items():
        before = previous.get(domain)
        if not before or min(now.sent, before.sent) < min_sent:
            continue
        delivery_drop = (before.delivery_rate - now.delivery_rate) * 100
        soft_rise = (now.soft_bounce_rate - before.soft_bounce_rate) * 100
        hard_rise = (now.hard_bounce_rate - before.hard_bounce_rate) * 100
        reasons = []
        if delivery_drop >= delivery_drop_pp:
            reasons.append("delivery_rate_drop")
        if soft_rise >= soft_bounce_rise_pp:
            reasons.append("soft_bounce_rate_rise")
        if hard_rise >= hard_bounce_rise_pp:
            reasons.append("hard_bounce_rate_rise")
        if reasons:
            queue.append({
                "domain": domain,
                "current_sent": now.sent,
                "previous_delivery_rate": round(before.delivery_rate * 100, 2),
                "current_delivery_rate": round(now.delivery_rate * 100, 2),
                "delivery_drop_pp": round(delivery_drop, 2),
                "soft_bounce_rise_pp": round(soft_rise, 2),
                "hard_bounce_rise_pp": round(hard_rise, 2),
                "reasons": ";".join(reasons),
                "review_status": "OPEN",
            })
    return sorted(queue, key=lambda item: (-float(item["delivery_drop_pp"]), str(item["domain"])))


def write_queue(path: Path, queue: list[dict[str, object]]) -> None:
    fields = ["domain", "current_sent", "previous_delivery_rate", "current_delivery_rate",
              "delivery_drop_pp", "soft_bounce_rise_pp", "hard_bounce_rise_pp", "reasons", "review_status"]
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        writer.writerows(queue)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous", type=Path)
    parser.add_argument("current", type=Path)
    parser.add_argument("--output", type=Path, default=Path("domain_review_queue.csv"))
    parser.add_argument("--min-sent", type=int, default=100)
    parser.add_argument("--delivery-drop-pp", type=float, default=3.0)
    parser.add_argument("--soft-bounce-rise-pp", type=float, default=2.0)
    parser.add_argument("--hard-bounce-rise-pp", type=float, default=1.0)
    parser.add_argument("--dry-run", action="store_true", help="print summary without writing output")
    args = parser.parse_args()
    try:
        previous = load_export(args.previous)
        current = load_export(args.current)
        queue = compare(previous, current, args.min_sent, args.delivery_drop_pp,
                        args.soft_bounce_rise_pp, args.hard_bounce_rise_pp)
    except (OSError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    summary = {"previous_domains": len(previous), "current_domains": len(current),
               "flagged_domains": len(queue), "dry_run": args.dry_run}
    if not args.dry_run:
        write_queue(args.output, queue)
        summary["output"] = str(args.output)
    print(json.dumps(summary, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
