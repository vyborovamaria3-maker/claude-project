import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const policy = path.join(path.dirname(fileURLToPath(import.meta.url)), "npm-audit-policy.mjs");

function auditJson(entries) {
  const counts = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: entries.length };
  for (const [, severity] of entries) counts[severity]++;
  return JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities: Object.fromEntries(entries.map(([name, severity, via]) => [name, {
      severity,
      via,
      effects: [],
    }])),
    metadata: { vulnerabilities: counts },
  });
}

function runPolicy(report) {
  const dir = mkdtempSync(path.join(tmpdir(), "audit-policy-"));
  const file = path.join(dir, "audit.json");
  writeFileSync(file, report, "utf8");
  try {
    return spawnSync(process.execPath, [policy, file], {
      encoding: "utf8",
      env: process.env,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const highVia = [{
  severity: "high",
  name: "example-package",
  title: "Example high severity advisory",
  url: "https://github.com/advisories/GHSA-0000-0000-0000",
}];
const criticalVia = [{
  severity: "critical",
  name: "example-critical",
  title: "Example critical advisory",
  url: "https://github.com/advisories/GHSA-1111-1111-1111",
}];

test("policy accepts a complete report with no vulnerabilities", () => {
  const result = runPolicy(auditJson([]));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /NPM_AUDIT_POLICY_OK/);
});

test("policy rejects every high severity advisory without an exception", () => {
  const result = runPolicy(auditJson([["example-package", "high", highVia]]));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no advisory waivers are permitted/);
  assert.match(result.stderr, /Example high severity advisory/);
});

test("policy rejects every critical severity advisory", () => {
  const result = runPolicy(auditJson([["example-critical", "critical", criticalVia]]));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Example critical advisory/);
});

test("policy accepts moderate-only findings", () => {
  const result = runPolicy(auditJson([["moderate-package", "moderate", [{
    severity: "moderate",
    name: "moderate-package",
    title: "Moderate advisory",
    url: "https://github.com/advisories/GHSA-2222-2222-2222",
  }]]]));
  assert.equal(result.status, 0, result.stderr);
});

test("policy fails closed when npm report lacks vulnerabilities object", () => {
  const result = runPolicy(JSON.stringify({ error: { summary: "registry unavailable" } }));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /does not contain a vulnerabilities object/);
});

test("policy fails closed on invalid JSON", () => {
  const result = runPolicy("{not-json");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unable to parse npm audit JSON/);
});

test("policy rejects an empty vulnerability map that omits a reported high finding", () => {
  const report = JSON.parse(auditJson([["example-package", "high", highVia]]));
  report.vulnerabilities = {};
  const result = runPolicy(JSON.stringify(report));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /totals do not match/);
});

test("policy rejects a vulnerability with missing severity", () => {
  const report = JSON.parse(auditJson([["example-package", "high", highVia]]));
  delete report.vulnerabilities["example-package"].severity;
  const result = runPolicy(JSON.stringify(report));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /malformed vulnerability entry/);
});

test("policy fails closed when a severe finding has no resolvable advisory object", () => {
  const result = runPolicy(auditJson([["mystery-package", "high", ["indirect-root"]]]));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no traceable severe advisory root/);
});

test("policy traces a transitive finding to its severe root advisory", () => {
  const result = runPolicy(auditJson([
    ["root-package", "high", [{
      severity: "high",
      name: "root-package",
      title: "Transitive high severity advisory",
      url: "https://github.com/advisories/GHSA-3333-3333-3333",
    }]],
    ["dependent-package", "high", ["root-package"]],
  ]));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Transitive high severity advisory/);
});
