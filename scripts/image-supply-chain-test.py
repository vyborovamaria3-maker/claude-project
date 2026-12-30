"""Synthetic immutable-image gate fixtures; no Docker, Trivy or user data."""

from __future__ import annotations

import datetime as dt
import hashlib
import importlib.util
import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "image_gate", Path(__file__).with_name("image-supply-chain.py")
)
assert spec and spec.loader
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
A = "sha256:" + "a" * 64
B = "sha256:" + "b" * 64
DATE = dt.date(2026, 12, 30)
INFO = {
    "image_id": A,
    "repo_digests": ["fixture@" + B],
    "architecture": "amd64",
    "os": "linux",
}


def vul(severity="HIGH", fixed="", version="1.0", package="fixture"):
    return {
        "VulnerabilityID": "CVE-2026-1234",
        "PkgName": package,
        "InstalledVersion": version,
        "Severity": severity,
        "FixedVersion": fixed,
        "Status": "affected",
    }


def doc(*findings, image=A):
    return {
        "ArtifactType": "container_image",
        "Metadata": {"ImageID": image, "ImageConfig": {"Env": ["SECRET=never-emit"]}},
        "Results": [
            {
                "Class": "os-pkgs",
                "Target": "fixture-target",
                "Vulnerabilities": list(findings),
            }
        ],
    }


def exc(**kw):
    return {
        "image_id": A,
        "vulnerability_id": "CVE-2026-1234",
        "target": "fixture-target",
        "package": "fixture",
        "installed_version": "1.0",
        "severity": "HIGH",
        "owner": "security-reviewer",
        "reason": "synthetic fixture only",
        "compensating_control": "isolated fixture",
        "expires_on": "2027-01-15",
        **kw,
    }


class ReportTest(unittest.TestCase):
    def ledger(self, rows):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "exceptions.json"
            p.write_text(json.dumps(rows))
            return m.exceptions(p, DATE)

    def test_unfixed_and_fixed_block(self):
        r = m.evaluate(INFO, doc(vul(), vul("CRITICAL", "1.1"), vul("MEDIUM")), {})
        self.assertFalse(r["pass"])
        self.assertEqual(r["blocked"], 2)
        self.assertEqual(r["high_critical_unfixed"], 1)
        self.assertEqual(r["counts"]["MEDIUM"], 1)
        self.assertNotIn("never-emit", json.dumps(r))

    def test_exact_exception_only(self):
        r = m.evaluate(
            INFO,
            doc(vul(), vul(version="1.1"), vul(package="other")),
            self.ledger([exc()]),
        )
        self.assertFalse(r["pass"])
        self.assertEqual(r["blocked"], 2)
        self.assertEqual(r["findings"][0]["decision"], "time-limited-exception")

    def test_exact_exception_pass(self):
        self.assertTrue(m.evaluate(INFO, doc(vul()), self.ledger([exc()]))["pass"])

    def test_exception_other_image_cannot_apply(self):
        self.assertFalse(
            m.evaluate(INFO, doc(vul()), self.ledger([exc(image_id=B)]))["pass"]
        )

    def test_exception_other_target_cannot_apply(self):
        self.assertFalse(
            m.evaluate(INFO, doc(vul()), self.ledger([exc(target="other")]))["pass"]
        )

    def test_expired_and_overlong(self):
        for row in (
            exc(expires_on="2026-12-30"),
            exc(expires_on="2027-06-30"),
            exc(severity="CRITICAL", expires_on="2027-02-01"),
        ):
            with self.subTest(row=row), self.assertRaises(m.GateError):
                self.ledger([row])

    def test_malformed_wildcard_duplicate(self):
        for rows in (
            [exc(package="*")],
            [exc(owner="")],
            [exc(image_id="latest")],
            [exc(), exc()],
        ):
            with self.subTest(rows=rows), self.assertRaises(m.GateError):
                self.ledger(rows)

    def test_unused_same_image_exception_fails(self):
        r = m.evaluate(INFO, doc(), self.ledger([exc()]))
        self.assertFalse(r["pass"])
        self.assertEqual(r["unused_scoped_exceptions"], 1)

    def test_missing_or_mismatched_metadata_fails(self):
        for report in (
            {},
            doc(vul(), image=B),
            {
                "ArtifactType": "container_image",
                "Metadata": {"ImageID": A},
                "Results": [],
            },
        ):
            with self.subTest(report=report), self.assertRaises(m.GateError):
                m.report_findings(report, A)

    def test_unknown_severity_malformed_result_fail(self):
        for v in (vul("unknown"), {"Severity": "HIGH"}):
            with self.assertRaises(m.GateError):
                m.report_findings(doc(v), A)

    def test_zero_findings_valid_analyzed_result(self):
        r = m.evaluate(INFO, doc(), {})
        self.assertTrue(r["pass"])
        self.assertEqual(r["blocked"], 0)

    def test_report_os_or_lang_required(self):
        x = doc()
        x["Results"][0]["Class"] = "secret"
        self.assertRaises(m.GateError, m.report_findings, x, A)

    def test_sbom_strips_unapproved_metadata(self):
        raw = {
            "bomFormat": "CycloneDX",
            "specVersion": "1.6",
            "metadata": {"Env": "never-emit"},
            "components": [
                {
                    "name": "fixture",
                    "type": "library",
                    "version": "1",
                    "properties": [{"name": "secret", "value": "never-emit"}],
                }
            ],
        }
        result = m.sanitize_sbom(raw, A)
        self.assertNotIn("never-emit", json.dumps(result))
        self.assertEqual(
            result["components"],
            [{"name": "fixture", "type": "library", "version": "1"}],
        )


class InventoryTest(unittest.TestCase):
    def setUp(self):
        self.scope = {"one/compose.yml": ["a", "b"], "two/compose.yml": ["a"]}
        self.safe = {
            "privileged": False,
            "host_network": False,
            "docker_socket_mount": False,
        }
        self.service = {
            "reference": "fixture:tag",
            "local_build": False,
            "profiles": [],
            "resource_review": self.safe,
        }
        self.specs = ["one=/tmp/one/compose.yml", "two=/tmp/two/compose.yml"]

    def plan(self, project, _file):
        return (
            {"a": self.service, "b": self.service}
            if project == "one"
            else {"a": self.service}
        )

    def test_dedup_all_project_services(self):
        with (
            patch.object(m, "compose_plan", side_effect=self.plan),
            patch.object(m, "image_info", return_value=INFO),
        ):
            inv = m.inventory(self.specs, runtime=False, scope=self.scope)
        self.assertTrue(inv["complete_scan_input"])
        self.assertEqual(len(inv["images"]), 1)
        self.assertEqual(sum(len(x["resolved"]) for x in inv["projects"].values()), 3)

    def test_missing_project_and_scope_drift_fail(self):
        with (
            patch.object(m, "compose_plan", return_value={"a": self.service}),
            patch.object(m, "image_info", return_value=INFO),
        ):
            inv = m.inventory(self.specs[:1], runtime=False, scope=self.scope)
        self.assertFalse(inv["complete_scan_input"])
        self.assertEqual(len(inv["errors"]), 2)

    def test_repository_digest_binding(self):
        self.assertTrue(
            m.registry_binding(
                "postgres:16-alpine", ["docker.io/library/postgres@" + A]
            )
        )
        self.assertFalse(
            m.registry_binding("postgres:16-alpine", ["evil/postgres@" + A])
        )
        self.assertFalse(m.registry_binding("postgres@" + A, ["postgres@" + B]))
        self.assertTrue(m.registry_binding("postgres@" + A, ["postgres@" + A]))

    def test_registry_no_digest_fails(self):
        with (
            patch.object(m, "compose_plan", side_effect=self.plan),
            patch.object(m, "image_info", return_value={**INFO, "repo_digests": []}),
        ):
            inv = m.inventory(self.specs, runtime=False, scope=self.scope)
        self.assertFalse(inv["complete_scan_input"])
        self.assertEqual(len(inv["errors"]), 3)

    def test_resource_danger_requires_review(self):
        unsafe = {**self.service, "resource_review": {**self.safe, "privileged": True}}
        with (
            patch.object(m, "compose_plan", return_value={"a": unsafe}),
            patch.object(m, "image_info", return_value=INFO),
        ):
            inv = m.inventory(self.specs, runtime=False, scope=self.scope)
        self.assertFalse(inv["complete_scan_input"])
        self.assertTrue(any("High-risk" in x["error"] for x in inv["errors"]))

    def test_runtime_orphan_fails_and_not_running_separate(self):
        rows = [
            {"service": "a", "container_id": "1" * 64, "image_id": A},
            {"service": "orphan", "container_id": "2" * 64, "image_id": A},
        ]
        with (
            patch.object(m, "compose_plan", side_effect=self.plan),
            patch.object(m, "runtime_images", return_value=rows),
            patch.object(m, "image_info", return_value=INFO),
        ):
            inv = m.inventory(self.specs, runtime=True, scope=self.scope)
        self.assertFalse(inv["complete_scan_input"])
        self.assertIsNone(inv["runtime_deployment_complete"])
        self.assertEqual(inv["projects"]["one"]["not_running"], ["b"])

    def test_snapshot_drift_detected(self):
        a = {"projects": {"x": 1}, "images": {A: INFO}, "errors": []}
        b = {**a, "projects": {"x": 2}}
        self.assertTrue(m.same_snapshot(a, a))
        self.assertFalse(m.same_snapshot(a, b))

    def test_config_projection_excludes_secrets_and_paths(self):
        service = {
            "environment": {"TOKEN": "never-emit"},
            "volumes": [{"source": "/private/docker.sock", "target": "/socket"}],
            "ports": [{"published": "1234"}],
            "deploy": {"resources": {"limits": {"memory": "256M", "cpus": "1"}}},
        }
        r = m.resource_view(service)
        self.assertTrue(r["docker_socket_mount"])
        self.assertTrue(r["memory_limit_configured"])
        self.assertNotIn("never-emit", json.dumps(r))
        self.assertNotIn("/private", json.dumps(r))

    def test_scope_manifest_rejects_empty_or_traversal(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "scope.json"
            for x in (
                {"schema": 1, "compose_files": {}},
                {"schema": 1, "compose_files": {"../x": ["a"]}},
            ):
                p.write_text(json.dumps(x))
                self.assertRaises(m.GateError, m.load_scope, p)


class SourceContractTest(unittest.TestCase):
    def test_exact_pinned_scope_manifest(self):
        root = Path(__file__).resolve().parents[1]
        scope, hashes = m.load_scope(
            root / "security/audit/production-image-scope.json"
        )
        self.assertEqual(len(scope), 4)
        self.assertEqual(sum(map(len, scope.values())), 31)
        source = Path(os.environ.get("IMAGE_AUDIT_SCOPE_ROOT", str(root)))
        for path, digest in hashes.items():
            with self.subTest(path=path):
                self.assertEqual(
                    hashlib.sha256((source / path).read_bytes()).hexdigest(), digest
                )

    def test_security_stack_trigger_preserves_hosted_pr_fence(self):
        root = Path(__file__).resolve().parents[1]
        text = (root / ".github/workflows/security-gates.yml").read_text()
        self.assertIn(
            "branches: [main, audit/integrated-production-readiness-20261230]", text
        )
        guards = "if: github.event_name != 'workflow_dispatch' || github.ref == 'refs/heads/main'"
        runner = "runs-on: ${{ github.event_name == 'pull_request' && 'ubuntu-latest' || vars.POTAPOFF_RUNNER || 'self-hosted' }}"
        self.assertEqual(text.count(guards), text.count(runner))
        self.assertGreater(text.count(runner), 0)
        self.assertNotIn("secrets.", text)
        self.assertIn("permissions:\n  contents: read", text)

    def test_final_job_gate_runs_all_expected_reports_and_fails_closed(self):
        root = Path(__file__).resolve().parents[1]
        text = (root / ".github/workflows/potapoff-predeploy-gate.yml").read_text()
        gate = text.split(
            "      - name: Enforce complete expected immutable-image vulnerability reports\n",
            1,
        )[1].split("      - name:", 1)[0]
        self.assertIn("if: always()", gate)
        self.assertNotIn("continue-on-error", gate)
        outcomes = re.findall(
            r"^          (SCAN_[A-Z_]+): \$\{\{ steps\.(scan_[a-z_]+)\.outcome \}\}$",
            gate,
            flags=re.MULTILINE,
        )
        self.assertEqual(len(outcomes), 3)
        run = "\n".join(
            line[10:]
            for line in gate.split("        run: |\n", 1)[1].splitlines()
            if line.startswith("          ")
        )
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)
            stub = path / "python3"
            stub.write_text(
                '#!/bin/sh\nprintf "%s\\n" "$*" >> "$TRACE"\ncase "$*" in *"${FAIL_TAG:-not-found}"*) exit 7;; esac\nexit 0\n'
            )
            stub.chmod(0o700)
            run = run.replace("${{ github.sha }}", "fixture").replace(
                "${{ runner.temp }}", d
            )
            for failed_tag, failed_scan, expected in (
                ("not-found", None, 0),
                ("potapoff-backend-predeploy", None, 1),
                ("not-found", outcomes[0][0], 1),
            ):
                trace = path / "trace"
                trace.write_text("")
                env = {
                    **os.environ,
                    "PATH": d + os.pathsep + os.environ.get("PATH", ""),
                    "TRACE": str(trace),
                    "FAIL_TAG": failed_tag,
                    **{k: "success" for k, _ in outcomes},
                }
                if failed_scan:
                    env[failed_scan] = "failure"
                result = subprocess.run(
                    ["bash", "-c", run], capture_output=True, env=env, check=False
                )
                self.assertEqual(result.returncode, expected)
                self.assertEqual(len(trace.read_text().splitlines()), 3)

    def test_all_selected_ci_image_scans_include_unfixed(self):
        root = Path(__file__).resolve().parents[1]
        total = 0
        for name in (
            "potapoff-predeploy-gate.yml",
            "admin-control-center.yml",
            "security-gates.yml",
            "intelligence-ci.yml",
        ):
            text = (root / ".github/workflows" / name).read_text()
            self.assertNotIn("ignore-unfixed: true", text)
            count = text.count("ignore-unfixed: false")
            total += count
            self.assertEqual(
                count, text.count("scripts/image-supply-chain.py verify-report")
            )
            self.assertEqual(count, text.count('rm -f -- "${{ runner.temp }}/'))
            self.assertEqual(
                text.count(
                    "Enforce complete expected immutable-image vulnerability reports"
                ),
                1,
            )
            for line in text.splitlines():
                if "path:" in line and "trivy-raw.json" in line:
                    self.fail("Raw image metadata uploaded")
        self.assertEqual(total, 6)


if __name__ == "__main__":
    unittest.main()
