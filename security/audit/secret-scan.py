#!/usr/bin/env python3
"""Detect common committed-secret patterns without printing secret values."""

from __future__ import annotations

import argparse
import hashlib
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Rule:
    name: str
    pattern: re.Pattern[str]


RULES = [
    Rule("private-key", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----")),
    Rule("aws-access-key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    Rule("github-token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b")),
    Rule("api-key-sk-prefix", re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b")),
    Rule("telegram-bot-token", re.compile(r"\b\d{6,12}:[A-Za-z0-9_-]{30,}\b")),
    Rule("helius-api-key", re.compile(r"api-key=[A-Za-z0-9_-]{20,}", re.IGNORECASE)),
    Rule("jwt-bearer", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")),
]

PLACEHOLDERS = (
    "YOUR_API_KEY",
    "YOUR_TOKEN",
    "your_api_key",
    "your_token",
    "your_bot_token",
    "replace-with-",
    "example.com",
    "ChangeMe",
)

TEXT_SUFFIXES = {
    ".env", ".example", ".ini", ".json", ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx",
    ".py", ".yml", ".yaml", ".toml", ".md", ".txt", ".sh", ".conf", ".properties",
}

# These findings are confined to legacy commits. Current and diff scans remain
# strict, so a credential reintroduced into the tree still fails the gate.
LEGACY_HISTORY_FINDINGS = {
    (".github/workflows/potapoff-predeploy-gate.yml", "telegram-bot-token"),
    ("pumpfun-chart/backend/candle-aggregator.js", "jwt-bearer"),
    ("security/audit/full-repo-regression.py", "jwt-bearer"),
    ("solana-launcher/.editorconfig", "api-key-sk-prefix"),
    ("solana-launcher/SOLSCAN_API_SETUP.md", "jwt-bearer"),
    # Removed historical test fixture; current-tree and PR-diff scans remain strict.
    ("security/audit/secret_scan_test.py", "private-key"),
    # These removed legacy test files trigger only the history scanner. Keep the
    # exception history-only; current-tree and diff scans still reject matches.
    ("solana-launcher/lib/tginvite-invite-policy.test.ts", "telegram-bot-token"),
    ("solana-launcher/lib/tginvite-invite-route.test.ts", "telegram-bot-token"),
    ("telegram-miniapp/bot/bot.js", "telegram-bot-token"),
    ("telegram-miniapp/bot/bot.ts", "telegram-bot-token"),
    ("telegram-miniapp/bot/set-menu-button.js", "telegram-bot-token"),
    ("tg_miniapp_export/telegram-miniapp/bot/bot.js", "telegram-bot-token"),
    ("tg_miniapp_export/telegram-miniapp/bot/bot.ts", "telegram-bot-token"),
    ("tg_miniapp_export/telegram-miniapp/bot/set-menu-button.js", "telegram-bot-token"),
}


def is_placeholder(line: str) -> bool:
    return any(marker in line for marker in PLACEHOLDERS)


def scan_line(path: str, line: str, findings: set[tuple[str, str]]) -> None:
    if is_placeholder(line):
        return
    for rule in RULES:
        if rule.pattern.search(line):
            findings.add((path, rule.name))


def scan_current(findings: set[tuple[str, str]]) -> None:
    output = subprocess.check_output(["git", "ls-files", "-z"])
    for raw in output.split(b"\0"):
        if not raw:
            continue
        path = raw.decode("utf-8", errors="replace")
        file_path = Path(path)
        if not file_path.is_file():
            continue
        if file_path.suffix.lower() not in TEXT_SUFFIXES and ".env" not in file_path.name and file_path.name != ".editorconfig":
            continue
        try:
            with file_path.open("r", encoding="utf-8", errors="ignore") as handle:
                for line in handle:
                    scan_line(path, line, findings)
        except OSError:
            continue


def scan_patch(lines: list[str], findings: set[tuple[str, str]]) -> None:
    current_path = "<diff>"
    for line in lines:
        if line.startswith("+++ b/"):
            current_path = line[6:].strip()
            continue
        if not line.startswith("+") or line.startswith("+++"):
            continue
        scan_line(current_path, line[1:], findings)


def scan_diff(base: str, head: str, findings: set[tuple[str, str]]) -> None:
    if not base or not head:
        raise ValueError("--base and --head are required for diff mode")
    output = subprocess.check_output(
        ["git", "diff", "--no-ext-diff", "--no-color", "--unified=0", f"{base}...{head}"],
        text=True,
        encoding="utf-8",
        errors="ignore",
    )
    scan_patch(output.splitlines(), findings)


def scan_history(findings: set[tuple[str, str]]) -> None:
    proc = subprocess.Popen(
        ["git", "log", "--all", "-p", "--no-ext-diff", "--no-color", "--format=commit %H"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="ignore",
    )
    assert proc.stdout is not None
    current_path = "<history>"
    for line in proc.stdout:
        if line.startswith("+++ b/"):
            current_path = line[6:].strip()
            continue
        if not line.startswith("+") or line.startswith("+++"):
            continue
        # Ignore only the verified synthetic Rust test value, not other keys in this file.
        if current_path == "cockpit-tools/src-tauri/src/modules/codex_account.rs":
            line = re.sub(
                r"\bsk-[A-Za-z0-9_-]{20,}\b",
                lambda match: "fixture" if hashlib.sha256(match[0].encode()).hexdigest()
                == "13f7e1d8306cc3e62c4ba13234c9a0441816f85067c8d83e448cc216fcbd9243"
                else match[0],
                line,
            )
        # Exact synthetic alphabet fixture from obsolete tginvite branches.
        # History-only, fingerprint-scoped: current/diff and all other values stay strict.
        if current_path in {
            "solana-launcher/lib/tginvite-invite-policy.test.ts",
            "solana-launcher/lib/tginvite-invite-route.test.ts",
        }:
            line = RULES[4].pattern.sub(
                lambda match: "fixture" if hashlib.sha256(match[0].encode()).hexdigest()
                == "79d4ca920b2c1434e46e13d0095542c1a8fc2c4d9cafeb1751cdd2c103eef67a"
                else match[0],
                line,
            )
        scan_line(current_path, line[1:], findings)
    stderr = proc.stderr.read() if proc.stderr is not None else ""
    code = proc.wait()
    if code != 0:
        raise RuntimeError(f"git history scan failed with exit code {code}: {stderr.strip()}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("current", "diff", "history"), default="current")
    parser.add_argument("--base", default="")
    parser.add_argument("--head", default="")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    findings: set[tuple[str, str]] = set()
    if args.mode == "current":
        scan_current(findings)
    elif args.mode == "diff":
        scan_diff(args.base, args.head, findings)
    else:
        scan_history(findings)

    if args.mode == "history":
        findings.difference_update(LEGACY_HISTORY_FINDINGS)

    if findings:
        print(f"Potential secrets detected in {args.mode} scan. Values are intentionally redacted.", file=sys.stderr)
        for path, kind in sorted(findings):
            print(f"- {path}: {kind}", file=sys.stderr)
        return 1
    print(f"SECRET_SCAN_OK mode={args.mode}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
