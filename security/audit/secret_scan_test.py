#!/usr/bin/env python3
"""Focused regression tests for the repository secret scanner."""

from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path

SCANNER_PATH = Path(__file__).with_name("secret-scan.py")
SPEC = importlib.util.spec_from_file_location("repository_secret_scan", SCANNER_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("unable to load secret scanner")
SCANNER = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = SCANNER
SPEC.loader.exec_module(SCANNER)


class SecretScannerTests(unittest.TestCase):
    def test_detects_token_even_when_placeholder_text_is_on_same_line(self) -> None:
        findings: set[tuple[str, str]] = set()
        fake_token = "ghp_" + ("A" * 36)
        SCANNER.scan_line(
            "sample.go",
            f'apiKey = "{fake_token}" // docs: example.com; replace-with-your-own',
            findings,
        )
        self.assertIn(("sample.go", "github-token"), findings)

    def test_placeholder_value_does_not_create_a_finding(self) -> None:
        findings: set[tuple[str, str]] = set()
        SCANNER.scan_line("config.ts", 'const apiKey = "YOUR_API_KEY";', findings)
        self.assertEqual(findings, set())

    def test_detects_database_credentials_without_exposing_the_value(self) -> None:
        findings: set[tuple[str, str]] = set()
        SCANNER.scan_line(
            "deployment.tf",
            "DATABASE_URL=postgresql://service:very-long-test-password@db.internal/app",
            findings,
        )
        self.assertIn(("deployment.tf", "postgres-credential-url"), findings)

    def test_detects_private_key_headers(self) -> None:
        findings: set[tuple[str, str]] = set()
        SCANNER.scan_line("identity.rs", "-----BEGIN OPENSSH PRIVATE KEY-----", findings)
        self.assertIn(("identity.rs", "private-key"), findings)

    def test_scans_major_source_and_configuration_formats(self) -> None:
        for suffix in (".go", ".rs", ".sql", ".lock", ".tf", ".xml", ".html", ".pem"):
            with self.subTest(suffix=suffix):
                self.assertIn(suffix, SCANNER.TEXT_SUFFIXES)


if __name__ == "__main__":
    unittest.main()
