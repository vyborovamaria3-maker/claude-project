import hashlib
import importlib.util
from pathlib import Path
import unittest
import sys
from unittest.mock import patch

MODULE_PATH = Path(__file__).with_name("secret-scan.py")
SPEC = importlib.util.spec_from_file_location("secret_scan", MODULE_PATH)
assert SPEC is not None and SPEC.loader is not None
secret_scan = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = secret_scan
SPEC.loader.exec_module(secret_scan)


class SecretScanTests(unittest.TestCase):
    def test_placeholder_elsewhere_on_line_does_not_hide_real_token(self):
        findings = set()
        token = "sk-" + ("A" * 28)
        secret_scan.scan_line("sample.py", f"example = 'YOUR_API_KEY'; actual = '{token}'", findings)
        self.assertIn(("sample.py", "api-key-sk-prefix"), findings)

    def test_placeholder_token_is_ignored(self):
        findings = set()
        secret_scan.scan_line("sample.env", "API_KEY=sk-replace-with-your-api-key-placeholder", findings)
        self.assertEqual(findings, set())

    def test_github_fine_grained_token_is_detected(self):
        findings = set()
        token = "github_pat_" + ("A" * 30)
        secret_scan.scan_line("config.yaml", f"token: {token}", findings)
        self.assertIn(("config.yaml", "github-fine-grained-token"), findings)

    def test_vendor_public_firebase_client_key_exception_is_path_scoped(self):
        findings = set()
        key = "AIza" + ("A" * 35)
        with patch.object(secret_scan, "PUBLIC_FIREBASE_KEY_SHA256", hashlib.sha256(key.encode()).hexdigest()):
            secret_scan.scan_line(
                "cockpit-tools/src-tauri/src/modules/windsurf_oauth.rs",
                f'const FIREBASE_API_KEY: &str = "{key}";',
                findings,
            )
        self.assertEqual(findings, set())

    def test_different_key_on_firebase_constant_line_is_detected(self):
        findings = set()
        known_key = "AIza" + ("A" * 35)
        unrelated_key = "AIza" + ("B" * 35)
        path = "cockpit-tools/src-tauri/src/modules/windsurf_oauth.rs"
        with patch.object(secret_scan, "PUBLIC_FIREBASE_KEY_SHA256", hashlib.sha256(known_key.encode()).hexdigest()):
            secret_scan.scan_line(
                path, f'const FIREBASE_API_KEY: &str = "{known_key}"; // {unrelated_key}', findings,
            )
        self.assertEqual(findings, {(path, "google-api-key")})

    def test_environment_variable_dsn_template_is_not_a_secret(self):
        findings = set()
        secret_scan.scan_line(
            "docker-compose.yaml",
            "DATABASE_URL=postgresql://app:${DB_PASSWORD:?set_DB_PASSWORD}@db:5432/app",
            findings,
        )
        self.assertEqual(findings, set())

    def test_google_api_key_in_other_file_is_still_detected(self):
        findings = set()
        key = "AIza" + ("A" * 35)
        secret_scan.scan_line("settings.py", f"API_KEY={key}", findings)
        self.assertIn(("settings.py", "google-api-key"), findings)

    def test_legacy_history_allowlist_does_not_exempt_current_or_diff_scans(self):
        findings = set()
        password = "x" * 24
        dsn = f"postgresql://ci:{password}@127.0.0.1:5432/test"
        path = ".github/workflows/admin-control-center.yml"
        secret_scan.scan_line(path, f"ADMIN_STATE_TEST_DSN={dsn}", findings)
        self.assertIn((path, "postgres-credential-url"), findings)
        self.assertIn((path, "postgres-credential-url"), secret_scan.LEGACY_HISTORY_FINDINGS)

    def test_history_exception_is_limited_to_audited_ancestry(self):
        path = ".github/workflows/admin-control-center.yml"
        password = "x" * 24
        added_line = f"+DATABASE_URL=postgresql://ci:{password}@127.0.0.1:5432/test"
        old_commit, new_commit = "a" * 40, "b" * 40
        findings, legacy = set(), set()
        secret_scan.scan_history_lines(
            [f"commit {old_commit}", f"+++ b/{path}", added_line],
            {old_commit}, findings, legacy,
        )
        self.assertEqual(findings, set())
        self.assertEqual(legacy, {(path, "postgres-credential-url")})
        secret_scan.scan_history_lines(
            [f"commit {new_commit}", f"+++ b/{path}", added_line],
            {old_commit}, findings, legacy,
        )
        self.assertEqual(findings, {(path, "postgres-credential-url")})

    def test_history_reports_origin_without_the_matching_value(self):
        from io import StringIO
        stream = StringIO()
        commit = "c" * 40
        token = "sk-" + "z" * 32
        with patch("sys.stderr", stream):
            secret_scan.scan_history_lines(
                ["commit " + commit, "+++ b/fixture.py", "+value=" + token],
                set(), set(), set(),
            )
        self.assertIn(commit, stream.getvalue())
        self.assertNotIn(token, stream.getvalue())

    def test_reviewed_fixture_is_bound_to_line_path_and_commit(self):
        path = "test.py"
        line = "token=sk-" + "Z" * 32
        digest = hashlib.sha256(line.encode()).hexdigest()
        sha = "c" * 40
        with patch.object(secret_scan, "REVIEWED_FIXTURE_LINES", {(sha, path, digest)}):
            for commit, name, value, expected in [
                (sha, path, line, False), ("d" * 40, path, line, True),
                (sha, "other.py", line, True), (sha, path, line + "X", True),
            ]:
                findings = set()
                secret_scan.scan_history_lines(
                    ["commit " + commit, "+++ b/" + name, "+" + value + "\n"],
                    set(), findings, set(),
                )
                self.assertEqual(bool(findings), expected)
            findings = set()
            secret_scan.scan_line(path, line, findings)
            self.assertTrue(findings)

    def test_database_url_credentials_are_detected(self):
        findings = set()
        database_url = "postgresql://service:" + "verylong" + "secret" + "@db.example:5432/app"
        secret_scan.scan_line("settings.py", f"DATABASE_URL={database_url}", findings)
        self.assertIn(("settings.py", "postgres-credential-url"), findings)


if __name__ == "__main__":
    unittest.main()
