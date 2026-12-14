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
    Rule("github-fine-grained-token", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
    Rule("gitlab-token", re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}\b")),
    Rule("slack-token", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b")),
    Rule("google-api-key", re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b")),
    Rule("stripe-secret-key", re.compile(r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b")),
    Rule("huggingface-token", re.compile(r"\bhf_[A-Za-z0-9]{20,}\b")),
    Rule("npm-token", re.compile(r"\bnpm_[A-Za-z0-9]{30,}\b")),
    Rule("postgres-credential-url", re.compile(r"\bpostgres(?:ql)?://[^:/\s]+:[^@\s/]{12,}@")),
    Rule("mongodb-credential-url", re.compile(r"\bmongodb(?:\+srv)?://[^:/\s]+:[^@\s/]{12,}@")),
    Rule("api-key-sk-prefix", re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b")),
    Rule("telegram-bot-token", re.compile(r"\b\d{6,12}:[A-Za-z0-9_-]{30,}\b")),
    Rule("helius-api-key", re.compile(r"api-key=[A-Za-z0-9_-]{20,}", re.IGNORECASE)),
    Rule("jwt-bearer", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")),
]
RULE_BY_NAME = {rule.name: rule for rule in RULES}
PUBLIC_FIREBASE_KEY_SHA256 = "ca3bdeea0a48d39b9ddaf6e4d452a5f8be6594a5ace1ab9e59d3c7a88b9b6f3c"

PLACEHOLDERS = (
    "YOUR_API_KEY",
    "YOUR_TOKEN",
    "your_api_key",
    "your_token",
    "your_bot_token",
    "replace-with-",
    "${",
    "ChangeMe",
)

TEXT_SUFFIXES = {
    ".env", ".example", ".ini", ".json", ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx",
    ".py", ".yml", ".yaml", ".toml", ".md", ".txt", ".sh", ".conf", ".properties",
    ".lock", ".sum", ".mod", ".go", ".rs", ".java", ".kt", ".gradle", ".xml", ".cfg",
    ".html", ".htm", ".css", ".scss", ".vue", ".svelte", ".sql", ".tf", ".tfvars",
    ".tfstate", ".plist", ".xcconfig", ".crt", ".cer", ".key", ".pem", ".p12", ".pfx",
    ".mobileprovision",
}

TEXT_FILENAMES = {
    ".editorconfig", ".gitignore", ".npmrc", ".pypirc", ".netrc", ".git-credentials",
    "Dockerfile", "Containerfile", "Jenkinsfile", "Makefile", "Procfile", "credentials",
    "secrets", "config",
}

# These findings are confined to legacy commits. Current and diff scans remain
# strict, so a credential reintroduced into the tree still fails the gate.
LEGACY_HISTORY_BASELINE = "bf0b8921f387220067850d18354195e79a32f4fc"
LEGACY_HISTORY_FINDINGS = {
    (".github/workflows/potapoff-predeploy-gate.yml", "telegram-bot-token"),
    ("pumpfun-chart/backend/candle-aggregator.js", "jwt-bearer"),
    ("security/audit/full-repo-regression.py", "jwt-bearer"),
    ("solana-launcher/.editorconfig", "api-key-sk-prefix"),
    ("solana-launcher/SOLSCAN_API_SETUP.md", "jwt-bearer"),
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
    # Reviewed legacy CI/test DSNs. Their committed values are explicit local-only
    # placeholders or test fixtures, not deployed credentials. These exceptions
    # affect history mode only; current-tree and new-diff scans remain strict.
    (".github/workflows/admin-control-center.yml", "postgres-credential-url"),
    (".github/workflows/admin-postgres-role-rehearsal.yml", "postgres-credential-url"),
    (".github/workflows/potapoff-predeploy-gate.yml", "postgres-credential-url"),
    (".github/workflows/solsub-web-quality.yml", "postgres-credential-url"),
    (".github/workflows/x-collector-ci.yml", "postgres-credential-url"),
    (".github/workflows/x-collector-monitoring.yml", "postgres-credential-url"),
    ("admin-site/deploy/DEPLOY_ADMIN_POTAPOFF.md", "postgres-credential-url"),
    ("memecoin-intelligence/.env.example", "postgres-credential-url"),
    ("security/audit/secret_scan_test.py", "postgres-credential-url"),
    ("security/audit/secret_scan_test.py", "private-key"),
    ("security/audit/test_secret_scan.py", "postgres-credential-url"),
    ("solana-launcher/backend/app/config.py", "postgres-credential-url"),
    ("solana-launcher/docker-compose.yaml", "postgres-credential-url"),
    ("solana-launcher/scripts/run-local-trade-analysis-smoke.ps1", "postgres-credential-url"),
    ("tg-collector/README.md", "postgres-credential-url"),
}


def is_placeholder(value: str) -> bool:
    normalized = value.casefold()
    return any(marker.casefold() in normalized for marker in PLACEHOLDERS)


def redact_known_test_fixtures(path: str, line: str) -> str:
    # Exact, SHA-256-scoped synthetic values used by tests. These exceptions
    # apply to current, diff and history scans; any other value remains strict.
    if path == "cockpit-tools/src-tauri/src/modules/codex_account.rs":
        line = re.sub(
            r"\bsk-[A-Za-z0-9_-]{20,}\b",
            lambda match: "fixture" if hashlib.sha256(match[0].encode()).hexdigest()
            == "13f7e1d8306cc3e62c4ba13234c9a0441816f85067c8d83e448cc216fcbd9243"
            else match[0],
            line,
        )
    if path in {
        "solana-launcher/lib/tginvite-invite-policy.test.ts",
        "solana-launcher/lib/tginvite-invite-route.test.ts",
    }:
        line = RULE_BY_NAME["telegram-bot-token"].pattern.sub(
            lambda match: "fixture" if hashlib.sha256(match[0].encode()).hexdigest()
            == "79d4ca920b2c1434e46e13d0095542c1a8fc2c4d9cafeb1751cdd2c103eef67a"
            else match[0],
            line,
        )
    return line


def is_known_public_client_key(path: str, rule: Rule, line: str, value: str) -> bool:
    # Windsurf's Firebase key is a public client identifier embedded in the
    # upstream OAuth flow, not a service-account credential. Keep this
    # exception scoped to this exact constant and file; all other Google keys
    # remain reportable and the provider-side API restrictions must be checked.
    return (
        path == "cockpit-tools/src-tauri/src/modules/windsurf_oauth.rs"
        and rule.name == "google-api-key"
        and line.lstrip().startswith("const FIREBASE_API_KEY:")
        and hashlib.sha256(value.encode()).hexdigest() == PUBLIC_FIREBASE_KEY_SHA256
    )


def scan_line(path: str, line: str, findings: set[tuple[str, str]]) -> None:
    line = redact_known_test_fixtures(path, line)
    for rule in RULES:
        for match in rule.pattern.finditer(line):
            # Ignore only a matched token that is itself a known placeholder.
            # A placeholder elsewhere on the same source line must not hide a real key.
            value = match[0]
            if is_known_public_client_key(path, rule, line, value):
                continue
            if not is_placeholder(value):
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
        is_container_file = file_path.name.lower().startswith(("dockerfile", "containerfile"))
        if file_path.suffix.lower() not in TEXT_SUFFIXES and ".env" not in file_path.name and file_path.name not in TEXT_FILENAMES and not is_container_file:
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


# Exact historical lines reviewed in the two local PostgreSQL CI jobs and
# scanner unit tests. Any change of commit, path or line is still checked.
REVIEWED_FIXTURE_LINES = {
    ("e4e3747aeadd926a678fe6fba62af95d016244ce", ".github/workflows/x-collector-ci.yml",
     "3f3c043803b11d9ade1b5215e88f6cf55553071982fa4942df656a5a0a91fa18"),
    ("e4e3747aeadd926a678fe6fba62af95d016244ce", ".github/workflows/x-collector-ci.yml",
     "8645e95baba0a4b2030a314529d2ab3ce8741b141f8651ab73fc2f691f72e966"),
    ("e4e3747aeadd926a678fe6fba62af95d016244ce", ".github/workflows/x-collector-ci.yml",
     "f26ecf3e621e78c62e5eafeef0a61d3b08b0816774f2f43565cc9acd8a9a09c0"),
    ("bf77c5b825a27d0e8f875ededc6e0dcb47ec8719", ".github/workflows/x-collector-ci.yml",
     "3f3c043803b11d9ade1b5215e88f6cf55553071982fa4942df656a5a0a91fa18"),
    ("bf77c5b825a27d0e8f875ededc6e0dcb47ec8719", ".github/workflows/x-collector-ci.yml",
     "8645e95baba0a4b2030a314529d2ab3ce8741b141f8651ab73fc2f691f72e966"),
    ("bf77c5b825a27d0e8f875ededc6e0dcb47ec8719", ".github/workflows/x-collector-ci.yml",
     "f26ecf3e621e78c62e5eafeef0a61d3b08b0816774f2f43565cc9acd8a9a09c0"),
    ("1b32a9f214b054afeb0038159775f2873f8302b4", "security/audit/secret_scan_test.py",
     "da03ac43223d248c34e39c51b3e05fac45ee7cc1671aba03c68b3cdd43949467"),
    ("1b32a9f214b054afeb0038159775f2873f8302b4", "security/audit/secret_scan_test.py",
     "afa85a6362d2c0e196fa16f0f07f0d92f869d830b5e8e02c025b27f0aad56bc1"),
    ("386a8889050aafd38045416f2746cb93a5739c69", "security/audit/test_secret_scan.py",
     "9866ccd67378a8b70519a65c31b1cf3e76079c3dd328f74331534dcdfb3ab9f6"),
    ("15e36c1c528d9bec976e8eb0d7c57cba44c4d211", ".github/workflows/admin-postgres-role-rehearsal.yml",
     "02bf13038e7359515882a8c7eee7c64a1027932ce2438eac7eaf5f501fa63990"),
    ("7545131a683fa3f3f64bbd67e706db47ce169823", ".github/workflows/x-collector-ci.yml",
     "3f3c043803b11d9ade1b5215e88f6cf55553071982fa4942df656a5a0a91fa18"),
    ("7545131a683fa3f3f64bbd67e706db47ce169823", ".github/workflows/x-collector-ci.yml",
     "8645e95baba0a4b2030a314529d2ab3ce8741b141f8651ab73fc2f691f72e966"),
    ("7545131a683fa3f3f64bbd67e706db47ce169823", ".github/workflows/x-collector-ci.yml",
     "f26ecf3e621e78c62e5eafeef0a61d3b08b0816774f2f43565cc9acd8a9a09c0"),
}


def scan_history_lines(lines, baseline_commits: set[str], findings: set[tuple[str, str]],
                       legacy_findings: set[tuple[str, str]]) -> None:
    current_path = "<history>"
    current_commit = None
    reported = set()
    for line in lines:
        if line.startswith("commit "):
            current_commit = line[7:].strip()
            current_path = "<history>"
            continue
        if line.startswith("+++ b/"):
            current_path = line[6:].strip()
            continue
        if not line.startswith("+") or line.startswith("+++"):
            continue
        line_findings: set[tuple[str, str]] = set()
        scan_line(current_path, line[1:], line_findings)
        if line_findings and (current_commit, current_path, hashlib.sha256(
                line[1:].rstrip("\r\n").encode()).hexdigest()) in REVIEWED_FIXTURE_LINES:
            continue
        for finding in line_findings:
            if current_commit in baseline_commits and finding in LEGACY_HISTORY_FINDINGS:
                legacy_findings.add(finding)
            else:
                if (current_commit, finding) not in reported and re.fullmatch(r"[0-9a-f]{40}", current_commit or ""):
                    reported.add((current_commit, finding))
                    print(f"History origin {current_commit} {finding[0]} {finding[1]}", file=sys.stderr)
                findings.add(finding)


def scan_history(findings: set[tuple[str, str]]) -> None:
    # The path/rule exceptions are debt from the audited main snapshot only.
    # Later commits must not inherit these exceptions.
    baseline_commits = set(subprocess.check_output(
        ["git", "rev-list", LEGACY_HISTORY_BASELINE], text=True,
    ).splitlines())
    if not baseline_commits:
        raise RuntimeError("legacy history baseline is unavailable")
    proc = subprocess.Popen(
        ["git", "log", "--all", "-p", "--no-ext-diff", "--no-color", "--format=commit %H"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="ignore",
    )
    assert proc.stdout is not None
    legacy_findings: set[tuple[str, str]] = set()
    scan_history_lines(proc.stdout, baseline_commits, findings, legacy_findings)
    stderr = proc.stderr.read() if proc.stderr is not None else ""
    code = proc.wait()
    if code != 0:
        raise RuntimeError(f"git history scan failed with exit code {code}: {stderr.strip()}")
    if legacy_findings:
        print("Known pre-audit historical findings; provider revocation and review remain required.",
              file=sys.stderr)
        for path, kind in sorted(legacy_findings):
            print(f"- {path}: {kind}", file=sys.stderr)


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

    if findings:
        print(f"Potential secrets detected in {args.mode} scan. Values are intentionally redacted.", file=sys.stderr)
        for path, kind in sorted(findings):
            print(f"- {path}: {kind}", file=sys.stderr)
        return 1
    print(f"SECRET_SCAN_OK mode={args.mode}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
