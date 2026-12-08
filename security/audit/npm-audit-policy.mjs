#!/usr/bin/env node

import fs from 'node:fs';
import process from 'node:process';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node npm-audit-policy.mjs <npm-audit.json>');
  process.exit(2);
}

let report;
try {
  report = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (error) {
  console.error(`NPM_AUDIT_POLICY_FAIL unable to parse npm audit JSON: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

// Fail closed on syntactically valid but incomplete npm output, including
// registry/network error envelopes. A failed audit must never look clean.
if (!report || typeof report !== 'object' ||
    !report.vulnerabilities ||
    typeof report.vulnerabilities !== 'object' ||
    Array.isArray(report.vulnerabilities)) {
  console.error('NPM_AUDIT_POLICY_FAIL npm audit report does not contain a vulnerabilities object.');
  process.exit(2);
}

const vulnerabilities = report.vulnerabilities;
const severities = ['info', 'low', 'moderate', 'high', 'critical'];
const counts = Object.fromEntries(severities.map(severity => [severity, 0]));
const findings = Object.entries(vulnerabilities);
for (const [packageName, value] of findings) {
  if (!value || !severities.includes(value.severity) || !Array.isArray(value.via)) {
    console.error(`NPM_AUDIT_POLICY_FAIL malformed vulnerability entry for ${packageName}.`);
    process.exit(2);
  }
  counts[value.severity]++;
}

const reportedCounts = report.metadata?.vulnerabilities;
if (report.auditReportVersion !== 2 || report.error ||
    reportedCounts?.total !== findings.length ||
    severities.some(severity => reportedCounts[severity] !== counts[severity])) {
  console.error('NPM_AUDIT_POLICY_FAIL npm audit totals do not match the reported vulnerability entries.');
  process.exit(2);
}

const highOrCritical = findings.filter(([, value]) =>
  value.severity === 'high' || value.severity === 'critical'
);

if (highOrCritical.length === 0) {
  console.log('NPM_AUDIT_POLICY_OK no high/critical vulnerabilities');
  process.exit(0);
}

function severeRoots(packageName, visiting = new Set()) {
  if (visiting.has(packageName)) return new Set();
  visiting.add(packageName);
  const value = vulnerabilities[packageName];
  const roots = new Set();
  if (!value || !Array.isArray(value.via)) return roots;
  for (const via of value.via) {
    if (typeof via === 'string') {
      for (const root of severeRoots(via, new Set(visiting))) roots.add(root);
    } else if (via && typeof via === 'object' &&
               (via.severity === 'high' || via.severity === 'critical')) {
      roots.add({
        name: via.name ?? packageName,
        severity: via.severity,
        title: via.title ?? 'unknown advisory',
        url: via.url ?? '',
      });
    }
  }
  return roots;
}

let unresolved = false;
console.error('NPM_AUDIT_POLICY_FAIL high/critical vulnerabilities must be remediated; no advisory waivers are permitted.');
for (const [packageName, value] of highOrCritical) {
  const roots = severeRoots(packageName);
  if (roots.size === 0) {
    unresolved = true;
    console.error(`- ${packageName}: ${value.severity}: no traceable severe advisory root`);
    continue;
  }
  for (const root of roots) {
    console.error(`- ${packageName}: ${value.severity}: ${root.title} ${root.url}`);
  }
}
if (unresolved) {
  console.error('NPM_AUDIT_POLICY_FAIL audit graph is incomplete; investigate the report before proceeding.');
}
process.exit(1);
