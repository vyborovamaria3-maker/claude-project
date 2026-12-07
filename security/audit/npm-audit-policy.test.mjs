import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const policy = path.join(path.dirname(fileURLToPath(import.meta.url)), "npm-audit-policy.mjs");

function auditJson(entries) {
  return JSON.stringify({
    vulnerabilities: Object.fromEntries(entries.map(([name, severity]) => [name, {
      severity,
      via: [],
      effects: [],
    }])),
  });
}

function runPolicy(report) {
  const dir = mkdtempSync(path.join(tmpdir(), "audit-policy-"));
  const file = path.join(dir, "audit.json");
  writeFileSync(file, report, "utf8");
  try {
    const result = spawnSync(process.execPath, [policy, file], {
      encoding: "utf8",
      env: process.env,
    });
    return { stdout: result.stdout ?? "", stderr: result.stderr ?? "", status: result.status };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("policy accepts a clean audit", () => {
  const result = runPolicy(auditJson([]));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /NPM_AUDIT_POLICY_OK/);
});

test("policy fails closed on a high-severity finding", () => {
  const result = runPolicy(auditJson([["some-package", "high"]]));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /NPM_AUDIT_POLICY_FAIL unexpected high\/critical advisories/);
  assert.match(result.stderr, /some-package: high/);
});

test("policy fails closed on a critical finding", () => {
  const result = runPolicy(auditJson([["critical-package", "critical"]]));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /critical-package: critical/);
});

test("policy fails closed when the npm report lacks the vulnerabilities object", () => {
  const result = runPolicy(JSON.stringify({ error: { summary: "broken lockfile" } }));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /does not contain a vulnerabilities object/);
});

test("policy ignores low and moderate findings but not high findings", () => {
  const result = runPolicy(auditJson([
    ["low-package", "low"],
    ["moderate-package", "moderate"],
  ]));
  assert.equal(result.status, 0, result.stderr);
});
