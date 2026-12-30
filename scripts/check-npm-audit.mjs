import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function verifyProductionAudit(report, exitCode) {
  if (![0, 1].includes(exitCode)) throw new Error('npm audit failed to execute');
  const counts = report?.metadata?.vulnerabilities;
  const keys = ['info', 'low', 'moderate', 'high', 'critical', 'total'];
  if (!counts || !keys.every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0)) {
    throw new Error('npm audit report has no complete vulnerability counts');
  }
  if (keys.slice(0, -1).reduce((sum, key) => sum + counts[key], 0) !== counts.total) {
    throw new Error('npm audit counts are inconsistent');
  }
  if (counts.high || counts.critical) throw new Error('Production dependencies contain HIGH/CRITICAL findings');
  if (Object.hasOwn(report, 'error') || (exitCode === 1 && counts.total === 0)) {
    throw new Error('npm audit failed to execute cleanly');
  }
  const entries = report.vulnerabilities;
  if (report.auditReportVersion !== 2 || !entries || typeof entries !== 'object' || Array.isArray(entries)) {
    throw new Error('Expected npm audit v2 package findings');
  }
  const severities = keys.slice(0, -1);
  const observed = Object.fromEntries(severities.map(key => [key, 0]));
  for (const entry of Object.values(entries)) {
    if (!severities.includes(entry?.severity)) throw new Error('Invalid package severity');
    observed[entry.severity]++;
  }
  if (severities.some(key => observed[key] !== counts[key])) {
    throw new Error('Package findings disagree with npm audit counts');
  }
  return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    const counts = verifyProductionAudit(report, Number(process.argv[3]));
    console.log(`Production dependency audit passed with ${counts.moderate} moderate and ${counts.low} low findings`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
