#!/usr/bin/env python3
"""Build a read-only Google Ads AI Max control audit from local CSV exports."""

from __future__ import annotations

import argparse
import csv
import json
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple


DEFAULT_CONFIG = {
    "campaign_name_aliases": [
        "Campaign",
        "Campaign name",
        "campaign",
        "campaign_name",
    ],
    "ai_max_enabled_aliases": [
        "AI Max enabled",
        "AI Max",
        "ai_max_enabled",
    ],
    "final_url_expansion_aliases": [
        "Final URL expansion enabled",
        "Final URL expansion",
        "final_url_expansion_enabled",
    ],
    "text_customization_aliases": [
        "Text customization enabled",
        "Text customization",
        "text_customization_enabled",
    ],
    "url_inclusions_aliases": [
        "URL inclusions present",
        "URL inclusions",
        "url_inclusions_present",
    ],
    "url_exclusions_aliases": [
        "URL exclusions present",
        "URL exclusions",
        "url_exclusions_present",
    ],
    "tracking_template_aliases": [
        "Tracking template",
        "Campaign tracking template",
        "tracking_template",
    ],
    "automatically_created_assets_aliases": [
        "Automatically created assets enabled",
        "Automatically created assets",
        "automatically_created_assets_enabled",
    ],
    "campaign_level_broad_match_aliases": [
        "Campaign-level broad match enabled",
        "Campaign-level broad match",
        "campaign_level_broad_match_enabled",
    ],
    "dynamic_search_ads_aliases": [
        "Dynamic Search Ads enabled",
        "Dynamic Search Ads",
        "dynamic_search_ads_enabled",
    ],
    "notes_aliases": [
        "Notes",
        "Comment",
        "comments",
    ],
    "rsa_campaign_aliases": [
        "Campaign",
        "Campaign name",
        "campaign",
        "campaign_name",
    ],
    "rsa_asset_text_aliases": [
        "Asset text",
        "Text",
        "Headline",
        "Description",
    ],
    "rsa_pin_aliases": [
        "Asset pinning",
        "Pinning",
        "Pinned",
        "Position",
        "Headline 1 position",
        "Headline 2 position",
        "Headline 3 position",
        "Description 1 position",
        "Description 2 position",
    ],
    "truthy_values": [
        "1",
        "true",
        "yes",
        "y",
        "enabled",
        "on",
        "present",
        "active",
    ],
    "falsy_values": [
        "0",
        "false",
        "no",
        "n",
        "disabled",
        "off",
        "absent",
        "inactive",
    ],
    "high_priority_score": 80,
    "medium_priority_score": 60,
}

AUTO_UPGRADE_START = date(2026, 9, 1)
DSA_UPGRADE_START = date(2027, 2, 1)


@dataclass(frozen=True)
class CampaignRow:
    campaign: str
    ai_max_enabled: Optional[bool]
    final_url_expansion_enabled: Optional[bool]
    text_customization_enabled: Optional[bool]
    url_inclusions_present: Optional[bool]
    url_exclusions_present: Optional[bool]
    tracking_template: str
    automatically_created_assets_enabled: Optional[bool]
    campaign_level_broad_match_enabled: Optional[bool]
    dynamic_search_ads_enabled: Optional[bool]
    notes: str
    source_file: str
    row_number: int


@dataclass(frozen=True)
class Finding:
    priority: str
    score: int
    issue_type: str
    confidence: str
    campaign: str
    reason: str
    recommended_review: str
    source_file: str
    row_number: int
    pinned_asset_count: int
    pinned_examples: str
    ai_max_enabled: Optional[bool]
    final_url_expansion_enabled: Optional[bool]
    text_customization_enabled: Optional[bool]
    url_inclusions_present: Optional[bool]
    url_exclusions_present: Optional[bool]
    tracking_template_present: bool
    automatically_created_assets_enabled: Optional[bool]
    campaign_level_broad_match_enabled: Optional[bool]
    dynamic_search_ads_enabled: Optional[bool]
    notes: str


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Read local Google Ads campaign and RSA exports, then build a review queue "
            "for AI Max, Final URL expansion, pinning, and auto-upgrade risks."
        )
    )
    parser.add_argument(
        "--campaigns-csv",
        dest="campaigns_csv",
        type=Path,
        action="append",
        required=True,
        help="Path to a CSV with campaign-level settings. Repeat for multiple exports.",
    )
    parser.add_argument(
        "--rsa-csv",
        dest="rsa_csv",
        type=Path,
        action="append",
        default=[],
        help="Optional CSV with RSA asset rows so the audit can detect pinned assets.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        required=True,
        help="Directory for the CSV, Markdown, and JSON reports.",
    )
    parser.add_argument(
        "--config",
        type=Path,
        help="Optional JSON config to override column aliases or thresholds.",
    )
    parser.add_argument(
        "--as-of-date",
        type=str,
        help="Optional YYYY-MM-DD date for reproducible reports.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Label the report as a safe local dry run.",
    )
    return parser.parse_args(argv)


def parse_as_of_date(raw: Optional[str]) -> date:
    if raw:
        return datetime.strptime(raw, "%Y-%m-%d").date()
    return date.today()


def load_config(path: Optional[Path]) -> Dict[str, object]:
    config = json.loads(json.dumps(DEFAULT_CONFIG))
    if path is None:
        return config
    overrides = json.loads(path.read_text(encoding="utf-8"))
    config.update(overrides)
    return config


def normalize_text(value: object) -> str:
    return " ".join(str(value or "").strip().split())


def resolve_value(row: Dict[str, str], aliases: Iterable[str]) -> str:
    for alias in aliases:
        if alias in row and row[alias] is not None:
            text = normalize_text(row[alias])
            if text:
                return text
    return ""


def parse_optional_bool(raw: str, config: Dict[str, object]) -> Optional[bool]:
    text = normalize_text(raw).lower()
    if not text:
        return None
    truthy = {value.lower() for value in config["truthy_values"]}
    falsy = {value.lower() for value in config["falsy_values"]}
    if text in truthy:
        return True
    if text in falsy:
        return False
    raise ValueError(f"Unsupported boolean value: {raw!r}")


def tracking_template_present(value: str) -> bool:
    return bool(normalize_text(value))


def load_campaigns(paths: Sequence[Path], config: Dict[str, object]) -> List[CampaignRow]:
    rows: List[CampaignRow] = []
    for path in paths:
        with path.open(newline="", encoding="utf-8-sig") as handle:
            reader = csv.DictReader(handle)
            if reader.fieldnames is None:
                raise ValueError(f"{path} has no header row.")
            for row_number, raw_row in enumerate(reader, start=2):
                campaign = resolve_value(raw_row, config["campaign_name_aliases"])
                if not campaign:
                    continue
                rows.append(
                    CampaignRow(
                        campaign=campaign,
                        ai_max_enabled=parse_optional_bool(
                            resolve_value(raw_row, config["ai_max_enabled_aliases"]),
                            config,
                        ),
                        final_url_expansion_enabled=parse_optional_bool(
                            resolve_value(raw_row, config["final_url_expansion_aliases"]),
                            config,
                        ),
                        text_customization_enabled=parse_optional_bool(
                            resolve_value(raw_row, config["text_customization_aliases"]),
                            config,
                        ),
                        url_inclusions_present=parse_optional_bool(
                            resolve_value(raw_row, config["url_inclusions_aliases"]),
                            config,
                        ),
                        url_exclusions_present=parse_optional_bool(
                            resolve_value(raw_row, config["url_exclusions_aliases"]),
                            config,
                        ),
                        tracking_template=resolve_value(raw_row, config["tracking_template_aliases"]),
                        automatically_created_assets_enabled=parse_optional_bool(
                            resolve_value(raw_row, config["automatically_created_assets_aliases"]),
                            config,
                        ),
                        campaign_level_broad_match_enabled=parse_optional_bool(
                            resolve_value(raw_row, config["campaign_level_broad_match_aliases"]),
                            config,
                        ),
                        dynamic_search_ads_enabled=parse_optional_bool(
                            resolve_value(raw_row, config["dynamic_search_ads_aliases"]),
                            config,
                        ),
                        notes=resolve_value(raw_row, config["notes_aliases"]),
                        source_file=path.name,
                        row_number=row_number,
                    )
                )
    return rows


def summarize_pinned_assets(paths: Sequence[Path], config: Dict[str, object]) -> Dict[str, Dict[str, object]]:
    summary: Dict[str, Dict[str, object]] = defaultdict(lambda: {"count": 0, "examples": []})
    for path in paths:
        with path.open(newline="", encoding="utf-8-sig") as handle:
            reader = csv.DictReader(handle)
            if reader.fieldnames is None:
                raise ValueError(f"{path} has no header row.")
            for raw_row in reader:
                campaign = resolve_value(raw_row, config["rsa_campaign_aliases"])
                if not campaign:
                    continue
                pin_value = resolve_value(raw_row, config["rsa_pin_aliases"]).upper()
                if not pin_value or pin_value in {"NONE", "UNPINNED", "UNSPECIFIED"}:
                    continue
                example = resolve_value(raw_row, config["rsa_asset_text_aliases"]) or pin_value
                summary[campaign]["count"] += 1
                examples: List[str] = summary[campaign]["examples"]
                if len(examples) < 3:
                    examples.append(example)
    return summary


def priority_for(score: int, config: Dict[str, object]) -> str:
    if score >= int(config["high_priority_score"]):
        return "high"
    if score >= int(config["medium_priority_score"]):
        return "medium"
    return "low"


def pinned_examples_text(record: Dict[str, object]) -> str:
    examples = record.get("examples", [])
    if not examples:
        return ""
    return "; ".join(examples)


def build_findings(
    campaigns: Sequence[CampaignRow],
    pinned_assets: Dict[str, Dict[str, object]],
    as_of_date: date,
    config: Dict[str, object],
) -> List[Finding]:
    findings: List[Finding] = []
    for row in campaigns:
        pin_record = pinned_assets.get(row.campaign, {"count": 0, "examples": []})
        pin_count = int(pin_record.get("count", 0))
        pin_examples = pinned_examples_text(pin_record)
        tracking_present = tracking_template_present(row.tracking_template)

        final_url_scope_on = row.final_url_expansion_enabled is True or row.url_inclusions_present is True

        if final_url_scope_on and pin_count > 0:
            findings.append(
                Finding(
                    priority=priority_for(94, config),
                    score=94,
                    issue_type="pinned_assets_ignored",
                    confidence="documented",
                    campaign=row.campaign,
                    reason=(
                        "Google Ads says pinned assets are not respected when Final URL expansion "
                        "or URL inclusions are in play, and this campaign still has pinned RSA assets."
                    ),
                    recommended_review=(
                        "Decide whether to remove pinning, narrow URL rules, or keep the campaign out of AI Max "
                        "until the copy and landing-page path agree."
                    ),
                    source_file=row.source_file,
                    row_number=row.row_number,
                    pinned_asset_count=pin_count,
                    pinned_examples=pin_examples,
                    ai_max_enabled=row.ai_max_enabled,
                    final_url_expansion_enabled=row.final_url_expansion_enabled,
                    text_customization_enabled=row.text_customization_enabled,
                    url_inclusions_present=row.url_inclusions_present,
                    url_exclusions_present=row.url_exclusions_present,
                    tracking_template_present=tracking_present,
                    automatically_created_assets_enabled=row.automatically_created_assets_enabled,
                    campaign_level_broad_match_enabled=row.campaign_level_broad_match_enabled,
                    dynamic_search_ads_enabled=row.dynamic_search_ads_enabled,
                    notes=row.notes,
                )
            )

        if row.final_url_expansion_enabled is True and tracking_present:
            findings.append(
                Finding(
                    priority=priority_for(84, config),
                    score=84,
                    issue_type="tracking_template_review",
                    confidence="documented",
                    campaign=row.campaign,
                    reason=(
                        "Google's AI Max help says dynamic landing pages can 404 if a tracking template is not "
                        "compatible, so any live tracking template deserves manual review before expansion stays on."
                    ),
                    recommended_review=(
                        "Open the tracking template, confirm it preserves the landing page URL, and dry-run one "
                        "live landing page before widening AI Max."
                    ),
                    source_file=row.source_file,
                    row_number=row.row_number,
                    pinned_asset_count=pin_count,
                    pinned_examples=pin_examples,
                    ai_max_enabled=row.ai_max_enabled,
                    final_url_expansion_enabled=row.final_url_expansion_enabled,
                    text_customization_enabled=row.text_customization_enabled,
                    url_inclusions_present=row.url_inclusions_present,
                    url_exclusions_present=row.url_exclusions_present,
                    tracking_template_present=tracking_present,
                    automatically_created_assets_enabled=row.automatically_created_assets_enabled,
                    campaign_level_broad_match_enabled=row.campaign_level_broad_match_enabled,
                    dynamic_search_ads_enabled=row.dynamic_search_ads_enabled,
                    notes=row.notes,
                )
            )

        if row.final_url_expansion_enabled is True and row.text_customization_enabled is False:
            findings.append(
                Finding(
                    priority=priority_for(76, config),
                    score=76,
                    issue_type="final_url_expansion_without_text_customization",
                    confidence="documented",
                    campaign=row.campaign,
                    reason=(
                        "Google says turning off text customization also turns off Final URL expansion. "
                        "This export shows Final URL expansion on while text customization is off, which needs a settings check."
                    ),
                    recommended_review=(
                        "Refresh the export and confirm whether the campaign state changed, because this combination "
                        "should not survive in production."
                    ),
                    source_file=row.source_file,
                    row_number=row.row_number,
                    pinned_asset_count=pin_count,
                    pinned_examples=pin_examples,
                    ai_max_enabled=row.ai_max_enabled,
                    final_url_expansion_enabled=row.final_url_expansion_enabled,
                    text_customization_enabled=row.text_customization_enabled,
                    url_inclusions_present=row.url_inclusions_present,
                    url_exclusions_present=row.url_exclusions_present,
                    tracking_template_present=tracking_present,
                    automatically_created_assets_enabled=row.automatically_created_assets_enabled,
                    campaign_level_broad_match_enabled=row.campaign_level_broad_match_enabled,
                    dynamic_search_ads_enabled=row.dynamic_search_ads_enabled,
                    notes=row.notes,
                )
            )

        if as_of_date >= AUTO_UPGRADE_START and row.ai_max_enabled is not True:
            if row.automatically_created_assets_enabled is True:
                findings.append(
                    Finding(
                        priority=priority_for(74, config),
                        score=74,
                        issue_type="aca_auto_upgrade_exposure",
                        confidence="documented",
                        campaign=row.campaign,
                        reason=(
                            "Google said campaigns with legacy Automatically Created Assets start auto-upgrading "
                            "to AI Max in September 2026."
                        ),
                        recommended_review=(
                            "Review this campaign before Google migrates it for you, and decide whether URL scope, "
                            "copy, and exclusions are ready."
                        ),
                        source_file=row.source_file,
                        row_number=row.row_number,
                        pinned_asset_count=pin_count,
                        pinned_examples=pin_examples,
                        ai_max_enabled=row.ai_max_enabled,
                        final_url_expansion_enabled=row.final_url_expansion_enabled,
                        text_customization_enabled=row.text_customization_enabled,
                        url_inclusions_present=row.url_inclusions_present,
                        url_exclusions_present=row.url_exclusions_present,
                        tracking_template_present=tracking_present,
                        automatically_created_assets_enabled=row.automatically_created_assets_enabled,
                        campaign_level_broad_match_enabled=row.campaign_level_broad_match_enabled,
                        dynamic_search_ads_enabled=row.dynamic_search_ads_enabled,
                        notes=row.notes,
                    )
                )

            if row.campaign_level_broad_match_enabled is True:
                findings.append(
                    Finding(
                        priority=priority_for(71, config),
                        score=71,
                        issue_type="broad_match_auto_upgrade_exposure",
                        confidence="documented",
                        campaign=row.campaign,
                        reason=(
                            "Google said campaigns using campaign-level broad match also start auto-upgrading "
                            "to AI Max in September 2026."
                        ),
                        recommended_review=(
                            "Check whether search term matching, URL scope, and reporting expectations are ready "
                            "before this campaign drifts into AI Max by default."
                        ),
                        source_file=row.source_file,
                        row_number=row.row_number,
                        pinned_asset_count=pin_count,
                        pinned_examples=pin_examples,
                        ai_max_enabled=row.ai_max_enabled,
                        final_url_expansion_enabled=row.final_url_expansion_enabled,
                        text_customization_enabled=row.text_customization_enabled,
                        url_inclusions_present=row.url_inclusions_present,
                        url_exclusions_present=row.url_exclusions_present,
                        tracking_template_present=tracking_present,
                        automatically_created_assets_enabled=row.automatically_created_assets_enabled,
                        campaign_level_broad_match_enabled=row.campaign_level_broad_match_enabled,
                        dynamic_search_ads_enabled=row.dynamic_search_ads_enabled,
                        notes=row.notes,
                    )
                )

        if row.dynamic_search_ads_enabled is True and row.ai_max_enabled is not True:
            findings.append(
                Finding(
                    priority=priority_for(63, config),
                    score=63,
                    issue_type="dsa_future_upgrade_notice",
                    confidence="documented",
                    campaign=row.campaign,
                    reason=(
                        "Google updated its migration plan on June 11, 2026: Dynamic Search Ads upgrade to AI Max "
                        f"starting {DSA_UPGRADE_START.isoformat()}."
                    ),
                    recommended_review=(
                        "Use the current season to capture exclusions, URL rules, and copy dependencies before "
                        "the DSA migration window opens."
                    ),
                    source_file=row.source_file,
                    row_number=row.row_number,
                    pinned_asset_count=pin_count,
                    pinned_examples=pin_examples,
                    ai_max_enabled=row.ai_max_enabled,
                    final_url_expansion_enabled=row.final_url_expansion_enabled,
                    text_customization_enabled=row.text_customization_enabled,
                    url_inclusions_present=row.url_inclusions_present,
                    url_exclusions_present=row.url_exclusions_present,
                    tracking_template_present=tracking_present,
                    automatically_created_assets_enabled=row.automatically_created_assets_enabled,
                    campaign_level_broad_match_enabled=row.campaign_level_broad_match_enabled,
                    dynamic_search_ads_enabled=row.dynamic_search_ads_enabled,
                    notes=row.notes,
                )
            )

    findings.sort(key=lambda item: (-item.score, item.campaign, item.issue_type))
    return findings


def write_csv(path: Path, findings: Sequence[Finding]) -> None:
    fieldnames = list(asdict(findings[0]).keys()) if findings else list(Finding.__dataclass_fields__.keys())
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for finding in findings:
            writer.writerow(asdict(finding))


def write_json(
    path: Path,
    findings: Sequence[Finding],
    campaigns: Sequence[CampaignRow],
    metadata: Dict[str, object],
) -> None:
    payload = {
        "metadata": metadata,
        "summary": {
            "campaign_count": len(campaigns),
            "finding_count": len(findings),
            "priority_breakdown": dict(Counter(finding.priority for finding in findings)),
            "issue_breakdown": dict(Counter(finding.issue_type for finding in findings)),
        },
        "findings": [asdict(finding) for finding in findings],
    }
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def markdown_table(findings: Sequence[Finding], limit: int = 10) -> List[str]:
    lines = [
        "| Priority | Score | Campaign | Issue | Why it surfaced |",
        "|---|---:|---|---|---|",
    ]
    for finding in findings[:limit]:
        lines.append(
            f"| {finding.priority} | {finding.score} | {finding.campaign} | "
            f"`{finding.issue_type}` | {finding.reason} |"
        )
    return lines


def write_markdown(
    path: Path,
    findings: Sequence[Finding],
    campaigns: Sequence[CampaignRow],
    metadata: Dict[str, object],
) -> None:
    priority_breakdown = Counter(finding.priority for finding in findings)
    issue_breakdown = Counter(finding.issue_type for finding in findings)
    lines = [
        "# Google Ads AI Max control audit",
        "",
        f"- Report date: {metadata['as_of_date']}",
        f"- Dry run: {'yes' if metadata['dry_run'] else 'no'}",
        f"- Campaign rows scanned: {len(campaigns)}",
        f"- Findings: {len(findings)}",
        "",
        "## What this audit checks",
        "",
        "- Pinned RSA assets that Google says will not be respected once Final URL expansion or URL inclusions are active.",
        "- Campaigns with live tracking templates that need a landing-page review before AI Max widens URL control.",
        "- September 2026 auto-upgrade exposure for legacy Automatically Created Assets and campaign-level broad match.",
        "- February 2027 Dynamic Search Ads upgrade exposure so teams can prepare before that window opens.",
        "",
        "## Priority breakdown",
        "",
        f"- High: {priority_breakdown.get('high', 0)}",
        f"- Medium: {priority_breakdown.get('medium', 0)}",
        f"- Low: {priority_breakdown.get('low', 0)}",
        "",
        "## Issue breakdown",
        "",
    ]
    for issue_type, count in sorted(issue_breakdown.items()):
        lines.append(f"- `{issue_type}`: {count}")
    if findings:
        lines.extend(
            [
                "",
                "## Top review queue",
                "",
                *markdown_table(findings),
            ]
        )
    else:
        lines.extend(["", "## Top review queue", "", "No findings surfaced in this export."])
    lines.extend(
        [
            "",
            "## Safe boundary",
            "",
            "This script reads exported CSV files and writes local reports. It never signs into Google Ads, changes a campaign, edits RSA assets, or touches a live account.",
        ]
    )
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def build_metadata(args: argparse.Namespace, as_of_date: date) -> Dict[str, object]:
    return {
        "as_of_date": as_of_date.isoformat(),
        "dry_run": bool(args.dry_run),
        "campaign_exports": [str(path) for path in args.campaigns_csv],
        "rsa_exports": [str(path) for path in args.rsa_csv],
    }


def ensure_output_dir(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    config = load_config(args.config)
    as_of_date = parse_as_of_date(args.as_of_date)
    campaigns = load_campaigns(args.campaigns_csv, config)
    pinned_assets = summarize_pinned_assets(args.rsa_csv, config)
    findings = build_findings(campaigns, pinned_assets, as_of_date, config)

    ensure_output_dir(args.output_dir)
    metadata = build_metadata(args, as_of_date)

    csv_path = args.output_dir / "ai_max_control_audit.csv"
    json_path = args.output_dir / "ai_max_control_audit.json"
    markdown_path = args.output_dir / "ai_max_control_audit.md"

    write_csv(csv_path, findings)
    write_json(json_path, findings, campaigns, metadata)
    write_markdown(markdown_path, findings, campaigns, metadata)

    print(f"Wrote {csv_path}")
    print(f"Wrote {json_path}")
    print(f"Wrote {markdown_path}")
    print(f"Scanned {len(campaigns)} campaign rows and surfaced {len(findings)} findings.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
