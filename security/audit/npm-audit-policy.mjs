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
  console.error(`Unable to parse npm audit JSON: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

// Fail closed on syntactically-valid-but-incomplete npm output (for example
// an npm error envelope): a failed or incomplete audit must never go green.
if (!report || typeof report !== 'object' || !report.vulnerabilities ||
    typeof report.vulnerabilities !== 'object' || Array.isArray(report.vulnerabilities)) {
  console.error('NPM_AUDIT_POLICY_FAIL npm audit report does not contain a vulnerabilities object; audit output is incomplete or the command failed.');
  process.exit(2);
}

const highOrCritical = Object.entries(report.vulnerabilities).filter(([, value]) =>
  value && (value.severity === 'high' || value.severity === 'critical')
);

if (highOrCritical.length > 0) {
  console.error('NPM_AUDIT_POLICY_FAIL unexpected high/critical advisories:');
  for (const [packageName, vulnerability] of highOrCritical) {
    console.error(`- ${packageName}: ${vulnerability.severity}`);
  }
  process.exit(1);
}

console.log('NPM_AUDIT_POLICY_OK no high/critical vulnerabilities');
