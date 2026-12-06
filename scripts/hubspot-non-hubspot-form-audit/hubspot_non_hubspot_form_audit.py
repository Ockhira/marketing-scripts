#!/usr/bin/env python3
"""Audit exported HTML for HubSpot non-HubSpot form collection risks.

This script stays local and read-only. It scans HTML files or snippets,
applies HubSpot's documented collection rules for non-HubSpot forms, and
writes a reviewable JSON report. It never calls HubSpot or edits a page.
"""

from __future__ import annotations

import argparse
import glob
import json
import re
import sys
from collections import Counter
from dataclasses import dataclass, field
from datetime import date
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

DEFAULT_MAX_FILES = 200
DEFAULT_REQUIRED_HIDDEN_FIELDS = ["utm_source", "utm_medium", "utm_campaign"]
HIGH_SIGNAL_HIDDEN_PATTERNS = (
    "utm_",
    "gclid",
    "fbclid",
    "msclkid",
    "campaign",
    "source",
    "medium",
    "content",
    "term",
    "referrer",
)
HUBSPOT_FORM_HINTS = ("hs-form", "hbspt", "hubspot")
HUBSPOT_HOST_HINTS = ("hsforms.com", "hubspot.com")
SUBMIT_BINDING_PATTERNS = (
    r"\.addEventListener\(\s*['\"]submit['\"]",
    r"\.onsubmit\s*=",
    r"\.addEventListener\(\s*['\"]click['\"]",
)


@dataclass
class FormRecord:
    index: int
    attrs: dict[str, str]
    hidden_fields: list[str] = field(default_factory=list)
    email_inputs: list[str] = field(default_factory=list)
    submit_inputs: int = 0
    submit_buttons: int = 0
    onsubmit: bool = False
    evidence: list[str] = field(default_factory=list)

    @property
    def action(self) -> str:
        return self.attrs.get("action", "")

    @property
    def label(self) -> str:
        form_id = self.attrs.get("id", "").strip()
        form_name = self.attrs.get("name", "").strip()
        if form_id:
            return f"#{form_id}"
        if form_name:
            return f"name={form_name}"
        return f"form-{self.index}"


class FormParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.forms: list[FormRecord] = []
        self._stack: list[FormRecord] = []
        self.file_flags = {
            "hubspot_embed_script": False,
            "iframes": 0,
        }

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        normalized = {key.lower(): (value or "") for key, value in attrs}

        if tag == "script":
            src = normalized.get("src", "")
            if "hsforms" in src or "js.hsforms.net" in src:
                self.file_flags["hubspot_embed_script"] = True

        if tag == "iframe":
            self.file_flags["iframes"] += 1

        if tag == "form":
            record = FormRecord(index=len(self.forms) + 1, attrs=normalized)
            record.onsubmit = "onsubmit" in normalized
            self.forms.append(record)
            self._stack.append(record)
            return

        if not self._stack:
            return

        current = self._stack[-1]
        if tag == "input":
            input_type = normalized.get("type", "text").lower()
            name = normalized.get("name") or normalized.get("id") or "(unnamed)"
            if input_type == "hidden":
                current.hidden_fields.append(name)
            elif input_type == "email":
                current.email_inputs.append(name)
            elif input_type == "submit":
                current.submit_inputs += 1
        elif tag == "button":
            button_type = normalized.get("type", "").lower()
            if button_type in ("", "submit"):
                current.submit_buttons += 1

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "form" and self._stack:
            self._stack.pop()


def load_config(config_path: str | None) -> dict[str, Any]:
    if not config_path:
        return {}
    with open(config_path, encoding="utf-8") as handle:
        return json.load(handle)


def build_config(args: argparse.Namespace) -> dict[str, Any]:
    file_config = load_config(args.config)
    config = {
        "input_globs": args.input_glob or file_config.get("input_globs", []),
        "exclude_globs": args.exclude_glob or file_config.get("exclude_globs", []),
        "required_hidden_fields": (
            args.required_hidden_field
            or file_config.get("required_hidden_fields", DEFAULT_REQUIRED_HIDDEN_FIELDS)
        ),
        "max_files": args.max_files or file_config.get("max_files", DEFAULT_MAX_FILES),
        "output_path": args.output or file_config.get("output_path"),
    }
    if not config["input_globs"]:
        raise ValueError("Provide at least one input glob with --input-glob or a config file.")
    return config


def resolve_input_paths(config: dict[str, Any]) -> list[Path]:
    paths: set[Path] = set()
    for pattern in config["input_globs"]:
        for match in glob.glob(pattern, recursive=True):
            path = Path(match).expanduser().resolve()
            if path.is_file():
                paths.add(path)

    excluded: set[Path] = set()
    for pattern in config.get("exclude_globs", []):
        for match in glob.glob(pattern, recursive=True):
            excluded.add(Path(match).expanduser().resolve())

    filtered = sorted(path for path in paths if path not in excluded)
    return filtered[: config["max_files"]]


def slugify_action_host(action: str) -> str:
    if not action:
        return ""
    parsed = urlparse(action)
    return parsed.netloc.lower()


def form_tokens(form: FormRecord) -> str:
    tokens = " ".join(
        [
            form.attrs.get("id", ""),
            form.attrs.get("name", ""),
            form.attrs.get("class", ""),
            form.attrs.get("data-form-id", ""),
            form.attrs.get("data-portal-id", ""),
        ]
    ).lower()
    return tokens


def is_hubspot_managed(form: FormRecord, file_flags: dict[str, Any]) -> tuple[bool, list[str]]:
    reasons: list[str] = []
    action_host = slugify_action_host(form.action)
    if any(host in action_host for host in HUBSPOT_HOST_HINTS):
        reasons.append(f"action host {action_host}")
    tokens = form_tokens(form)
    if any(hint in tokens for hint in HUBSPOT_FORM_HINTS):
        reasons.append("HubSpot-specific id/class/data attribute")
    if file_flags.get("hubspot_embed_script") and ("data-form-id" in form.attrs or "data-portal-id" in form.attrs):
        reasons.append("HubSpot embed script with form ids")
    return bool(reasons), reasons


def hidden_field_priority(field_name: str, required_fields: list[str]) -> bool:
    lowered = field_name.lower()
    return lowered in {field.lower() for field in required_fields} or any(
        pattern in lowered for pattern in HIGH_SIGNAL_HIDDEN_PATTERNS
    )


def has_submit_binding(html: str, form: FormRecord) -> bool:
    if form.onsubmit:
        return True
    snippet = html.lower()
    return any(re.search(pattern, snippet, re.I) for pattern in SUBMIT_BINDING_PATTERNS)


def make_issue(
    severity: str,
    code: str,
    summary: str,
    evidence: list[str],
    recommendation: str,
) -> dict[str, Any]:
    return {
        "severity": severity,
        "code": code,
        "summary": summary,
        "evidence": evidence,
        "recommendation": recommendation,
    }


def audit_form(
    html: str,
    file_path: Path,
    form: FormRecord,
    file_flags: dict[str, Any],
    config: dict[str, Any],
) -> dict[str, Any]:
    managed, reasons = is_hubspot_managed(form, file_flags)
    issues: list[dict[str, Any]] = []

    if not managed and form.hidden_fields:
        priority_fields = [
            name for name in form.hidden_fields if hidden_field_priority(name, config["required_hidden_fields"])
        ]
        severity = "high" if priority_fields else "medium"
        evidence = [f"hidden fields: {', '.join(form.hidden_fields[:8])}"]
        if priority_fields:
            evidence.append(f"high-signal marketing fields: {', '.join(priority_fields[:8])}")
        issues.append(
            make_issue(
                severity=severity,
                code="hidden_fields_not_collected",
                summary="HubSpot's non-HubSpot forms tool does not collect hidden fields.",
                evidence=evidence,
                recommendation=(
                    "Move required source data into a supported collection path: a real HubSpot form, "
                    "a direct form submission integration, or a visible field pattern that your team has validated."
                ),
            )
        )

    if not managed and not form.email_inputs:
        issues.append(
            make_issue(
                severity="high",
                code="missing_email_input",
                summary="HubSpot requires an email input to collect a non-HubSpot form submission.",
                evidence=["no <input type=\"email\"> found in the form"],
                recommendation="Add a standard email input field or route the form through a direct HubSpot form/API flow.",
            )
        )

    if not managed and form.submit_inputs == 0:
        issues.append(
            make_issue(
                severity="medium",
                code="missing_standard_submit_input",
                summary="HubSpot documents a standard <input type=\"submit\"> requirement for non-HubSpot forms.",
                evidence=[f"submit inputs: {form.submit_inputs}", f"submit buttons: {form.submit_buttons}"],
                recommendation="Validate this form with a live staging submission or switch to a standard submit input for safer capture.",
            )
        )

    if not managed and has_submit_binding(html, form):
        issues.append(
            make_issue(
                severity="medium",
                code="submit_binding_manual_review",
                summary="JavaScript submit handling can prevent HubSpot from seeing the form submission event.",
                evidence=["inline onsubmit handler or submit/click listener detected in the file"],
                recommendation="Review whether JavaScript intercepts submission before HubSpot tracking code can record it.",
            )
        )

    if not managed and file_flags.get("iframes"):
        issues.append(
            make_issue(
                severity="low",
                code="iframe_present_manual_review",
                summary="HubSpot does not collect non-HubSpot forms inside an iframe.",
                evidence=[f"iframes in file: {file_flags['iframes']}"],
                recommendation="Confirm the audited form is not rendered inside an iframe in production.",
            )
        )

    label = form.label
    if reasons:
        label = f"{label} (HubSpot-managed)"

    return {
        "form_label": label,
        "file_path": str(file_path),
        "likely_hubspot_managed": managed,
        "hubspot_evidence": reasons,
        "action": form.action,
        "issues": sorted(
            issues,
            key=lambda item: {"high": 0, "medium": 1, "low": 2}[item["severity"]],
        ),
    }


def audit_file(file_path: Path, config: dict[str, Any]) -> dict[str, Any]:
    html = file_path.read_text(encoding="utf-8")
    parser = FormParser()
    parser.feed(html)

    audited_forms = [
        audit_form(html=html, file_path=file_path, form=form, file_flags=parser.file_flags, config=config)
        for form in parser.forms
    ]
    return {
        "path": str(file_path),
        "forms_found": len(parser.forms),
        "forms_flagged": sum(1 for form in audited_forms if form["issues"]),
        "forms": audited_forms,
    }


def build_report(paths: list[Path], config: dict[str, Any]) -> dict[str, Any]:
    files = [audit_file(path, config) for path in paths]
    severity_counts = Counter()
    issue_total = 0
    forms_found = 0
    forms_flagged = 0
    for file_report in files:
        forms_found += file_report["forms_found"]
        forms_flagged += file_report["forms_flagged"]
        for form in file_report["forms"]:
            for issue in form["issues"]:
                severity_counts[issue["severity"]] += 1
                issue_total += 1

    return {
        "generated_on": str(date.today()),
        "script": "hubspot_non_hubspot_form_audit.py",
        "boundary": (
            "Reads exported HTML files, applies HubSpot's documented non-HubSpot form rules, "
            "and writes a reviewable local JSON report. It never submits, edits, or calls HubSpot."
        ),
        "config": {
            "input_globs": config["input_globs"],
            "exclude_globs": config.get("exclude_globs", []),
            "required_hidden_fields": config["required_hidden_fields"],
            "max_files": config["max_files"],
        },
        "summary": {
            "files_scanned": len(paths),
            "forms_found": forms_found,
            "forms_flagged": forms_flagged,
            "issues_total": issue_total,
            "severity_counts": dict(severity_counts),
        },
        "files": files,
    }


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", help="Path to a JSON config file.")
    parser.add_argument("--input-glob", action="append", help="Glob of HTML files to scan.")
    parser.add_argument("--exclude-glob", action="append", help="Glob of files to exclude.")
    parser.add_argument(
        "--required-hidden-field",
        action="append",
        help="Hidden field names that should escalate to high severity when present.",
    )
    parser.add_argument("--max-files", type=int, help="Maximum number of files to scan.")
    parser.add_argument("--output", help="Where to write the JSON report.")
    parser.add_argument("--stdout", action="store_true", help="Also print the JSON report.")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv or sys.argv[1:])
    try:
        config = build_config(args)
        paths = resolve_input_paths(config)
        if not paths:
            raise ValueError("No files matched the provided input globs.")
        report = build_report(paths, config)
        output_path = config.get("output_path")
        if output_path:
            target = Path(output_path).expanduser().resolve()
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        if args.stdout or not output_path:
            print(json.dumps(report, indent=2))
        return 0
    except Exception as exc:  # pragma: no cover - handled by integration tests via exit code
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
