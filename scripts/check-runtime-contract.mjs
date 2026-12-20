import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const expectedNodeMajor = 22;
const coreWorkspaces = [
  "x-collector",
  "tg-collector",
  "intelligence",
  "packages/contracts",
  "packages/db-common",
  "packages/event-outbox",
  "packages/shared-utils",
  "packages/ai-gateway",
  "solana-launcher",
  "solana-subscription-service",
  "memecoin-intelligence",
];

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(root, relativePath), "utf8"));
}

const nvmrc = fs.readFileSync(path.join(root, ".nvmrc"), "utf8").trim();
if (Number.parseInt(nvmrc.replace(/^v/, ""), 10) !== expectedNodeMajor) {
  throw new Error(`.nvmrc must select Node ${expectedNodeMajor}, found "${nvmrc}"`);
}

const failures = [];
for (const workspace of coreWorkspaces) {
  const manifestPath = path.join(workspace, "package.json");
  let manifest;
  try {
    manifest = readJson(manifestPath);
  } catch (error) {
    failures.push(`${manifestPath}: cannot read manifest (${error.message})`);
    continue;
  }

  const engine = manifest.engines?.node;
  if (typeof engine !== "string" || !/(^|[^0-9])22([^0-9]|$)/.test(engine) || !/>=\s*22/.test(engine)) {
    failures.push(`${manifestPath}: expected engines.node to require Node 22+, found ${JSON.stringify(engine)}`);
  }
}

if (failures.length > 0) {
  console.error("Runtime contract failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`Runtime contract passed for ${coreWorkspaces.length} core workspaces on Node ${expectedNodeMajor}.`);
