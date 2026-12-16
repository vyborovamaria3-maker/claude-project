import { readFileSync } from "node:fs";
import { isSolanaPublicKey } from "@claude-project/contracts";

const registry = JSON.parse(readFileSync(new URL("../data/solana-program-labels.json", import.meta.url), "utf8"));
const staticLabels = new Map();
for (const row of registry.entries ?? []) {
  if (!isSolanaPublicKey(row.address) || typeof row.name !== "string" || !row.name.trim() ||
      typeof row.sourceUrl !== "string" || !/^https:\/\//.test(row.sourceUrl)) {
    throw new TypeError("invalid_static_wallet_label_registry");
  }
  if (staticLabels.has(row.address)) throw new TypeError("duplicate_static_wallet_label");
  staticLabels.set(row.address, {
    name: row.name.trim(),
    type: row.type,
    category: row.category,
    tags: Array.isArray(row.tags) ? row.tags.filter(x => typeof x === "string").slice(0, 20) : [],
    source: "solana_official_docs",
    sourceUrl: row.sourceUrl,
    evidenceClass: "official_program_id",
    classification: "protocol_infrastructure",
    infrastructureLike: true,
    riskTagged: false,
  });
}

const HELIUS_IDENTITY_URL = "https://api.helius.xyz/v1/wallet/batch-identity";
const HELIUS_DOCS_URL = "https://www.helius.dev/wallet-api";
const HELIUS_CREDITS_PER_REQUEST = 100;
const HELIUS_BATCH_LIMIT = 100;
const infrastructureSignals = [
  "infrastructure", "centralized exchange", "exchange", "bridge", "defi", "protocol",
  "validator", "stake pool", "staking", "system", "payments", "fees", "treasury",
  "market maker", "trading firm", "trading app", "aggregator", "launchpad", "jito",
  "native", "swap", "tools",
];
const riskSignals = ["hacker", "scammer", "scam", "rugger", "exploiter", "malicious"];

function cleanText(value, max=120) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001F\u007F-\u009F]/g," ").trim().slice(0, max) : "";
}

function cleanTags(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(x => typeof x === "string")
    .map(x => cleanText(x, 80)).filter(Boolean))].slice(0, 20);
}

function classifyIdentity(type, category, tags, hasLabel) {
  const signals = [type, category, ...tags].map(x => x.toLowerCase());
  const isRiskTagged = signals.some(x => riskSignals.some(s => x.includes(s)));
  const isExchange = signals.some(x => x === "exchange" || x.includes("centralized exchange"));
  const isInfrastructure = type === "program" || signals.some(x =>
    infrastructureSignals.some(s => x.includes(s)));
  if (isExchange) return {classification:"centralized_exchange",infrastructureLike:true,riskTagged:isRiskTagged};
  if (isRiskTagged) return {classification:"risk_tagged",infrastructureLike:false,riskTagged:true};
  if (isInfrastructure) return {classification:"protocol_infrastructure",infrastructureLike:true,riskTagged:false};
  if (hasLabel) return {classification:"named_entity",infrastructureLike:false,riskTagged:false};
  return {classification:"unlabeled",infrastructureLike:false,riskTagged:false};
}

function addTarget(targets, address, role, weight=1) {
  if (!isSolanaPublicKey(address)) return;
  const row = targets.get(address) ?? {address,roles:new Set(),occurrences:0,priority:0};
  row.roles.add(role);
  row.occurrences++;
  row.priority += weight;
  targets.set(address,row);
}

export function collectWalletLabelTargets(report, {limit=HELIUS_BATCH_LIMIT}={}) {
  if (!Number.isInteger(limit) || limit<1 || limit>HELIUS_BATCH_LIMIT)
    throw new RangeError("invalid_wallet_label_limit");
  const targets = new Map();
  const graph = report?.fundingGraph ?? {};
  for (const row of graph.externalFunders ?? []) addTarget(targets,row.sender,"current_external_funder",5);
  for (const row of graph.creatorFunders ?? []) addTarget(targets,row.sender,"current_creator_funder",5);
  for (const row of graph.relayPaths ?? []) addTarget(targets,row.root,"current_relay_root",4);
  for (const row of graph.threeHopPaths ?? []) addTarget(targets,row.root,"current_three_hop_root",4);
  for (const row of graph.multiHopPaths ?? []) addTarget(targets,row.root,"current_multi_hop_root",4);

  const crossLaunch = report?.crossLaunchFunding ?? {};
  for (const row of crossLaunch.recurrentFunders ?? []) addTarget(targets,row.sender,"cross_launch_recurrent_funder",4);
  for (const row of crossLaunch.recurrentRelayRoots ?? []) addTarget(targets,row.root,"cross_launch_relay_root",3);
  for (const row of crossLaunch.recurrentThreeHopRoots ?? []) addTarget(targets,row.root,"cross_launch_three_hop_root",3);
  for (const row of crossLaunch.recurrentMultiHopRoots ?? []) addTarget(targets,row.root,"cross_launch_multi_hop_root",3);
  for (const row of crossLaunch.recurrentCreatorFunders ?? []) addTarget(targets,row.sender,"cross_launch_creator_funder",4);

  const crossDeveloper = report?.crossDeveloperFunding ?? {};
  for (const row of crossDeveloper.sharedSources ?? []) addTarget(targets,row.root,"cross_developer_shared_root",5);

  const all = [...targets.values()].map(row => ({
    address:row.address,roles:[...row.roles].sort(),occurrences:row.occurrences,priority:row.priority,
  })).sort((a,b)=>b.priority-a.priority || b.occurrences-a.occurrences || a.address.localeCompare(b.address));
  return {all,selected:all.slice(0,limit),limit,truncatedCount:Math.max(0,all.length-limit)};
}

function responseRows(payload) {
  if (Array.isArray(payload)) return payload;
  for (const key of ["data","result","identities"]) {
    if (Array.isArray(payload?.[key])) return payload[key];
  }
  return null;
}

function normalizeProviderRows(rows, requested, retrievedAt) {
  const byAddress = new Map();
  let rejectedRows = 0;
  for (const row of rows) {
    const address = row && typeof row === "object" ? row.address : null;
    if (!isSolanaPublicKey(address) || !requested.has(address) || byAddress.has(address)) {
      rejectedRows++;
      continue;
    }
    const type = cleanText(row.type, 60).toLowerCase() || "unknown";
    const name = cleanText(row.name);
    const category = cleanText(row.category, 100);
    const tags = cleanTags(row.tags);
    const hasLabel = Boolean(name || category || tags.length ||
      (type !== "unknown" && type !== "wallet" && type !== "address"));
    const classification = classifyIdentity(type,category,tags,hasLabel);
    byAddress.set(address,{
      address,
      status:hasLabel ? "labeled" : "unlabeled",
      labels:hasLabel ? [{
        name:name || null,type,category:category || null,tags,
        source:"helius_wallet_api",sourceUrl:HELIUS_DOCS_URL,
        evidenceClass:"provider_identity",retrievedAt,
        ...classification,
      }] : [],
      classification:classification.classification,
      infrastructureLike:classification.infrastructureLike,
      riskTagged:classification.riskTagged,
      providerType:type,
    });
  }
  return {byAddress,rejectedRows};
}

async function fetchHeliusBatch(addresses, apiKey, fetchImpl, timeoutMs) {
  if (typeof fetchImpl !== "function") return {errorCode:"fetch_unavailable"};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(),timeoutMs);
  timer.unref?.();
  try {
    const response = await fetchImpl(HELIUS_IDENTITY_URL,{
      method:"POST",redirect:"error",
      headers:{"content-type":"application/json","X-Api-Key":apiKey},
      body:JSON.stringify({addresses}),
      signal:controller.signal,
    });
    if (!response?.ok) return {errorCode:"http_"+String(response?.status ?? "unknown")};
    let payload;
    try { payload=await response.json(); }
    catch { return {errorCode:"invalid_json"}; }
    const rows=responseRows(payload);
    return rows ? {rows} : {errorCode:"invalid_response"};
  } catch (error) {
    return {errorCode:controller.signal.aborted ? "timeout" : "network_error"};
  } finally {
    clearTimeout(timer);
  }
}

export async function attachWalletLabels(report, {
  resolve=false, apiKey, fetchImpl=globalThis.fetch, limit=HELIUS_BATCH_LIMIT,
  now=Date.now(), timeoutMs=15000,
}={}) {
  if (!Number.isInteger(limit) || limit<1 || limit>HELIUS_BATCH_LIMIT)
    throw new RangeError("invalid_wallet_label_limit");
  if (!Number.isSafeInteger(now) || now<1) throw new TypeError("invalid_wallet_label_clock");
  if (!Number.isInteger(timeoutMs) || timeoutMs<1000 || timeoutMs>60000)
    throw new RangeError("invalid_wallet_label_timeout");
  const targets=collectWalletLabelTargets(report,{limit});
  const targetAddresses=targets.all.map(row=>row.address);
  const selectedAddresses=new Set(targets.selected.map(row=>row.address));
  const staticRows=new Map(targetAddresses.flatMap(address => {
    const label=staticLabels.get(address);
    return label ? [[address,{
      address,status:"labeled",labels:[label],classification:label.classification,
      infrastructureLike:true,riskTagged:false,providerType:"program",source:"solana_official_docs",
    }]] : [];
  }));
  const selectedDynamic=targets.selected.map(row=>row.address)
    .filter(address=>!staticRows.has(address));
  let providerRows=new Map(),providerErrorCode=null,rejectedRows=0,providerReturnedCount=0;
  let requestsMade=0,retrievedAt=null,providerStatus=resolve?"complete":"not_requested";
  if (resolve && selectedDynamic.length && !apiKey?.trim())
    throw new Error("missing_helius_wallet_api_key");
  if (resolve && selectedDynamic.length) {
    requestsMade=1;
    retrievedAt=new Date(now).toISOString();
    const result=await fetchHeliusBatch(selectedDynamic,apiKey.trim(),fetchImpl,timeoutMs);
    if (result.errorCode) {
      providerStatus="provider_error";
      providerErrorCode=result.errorCode;
    } else {
      const normalized=normalizeProviderRows(result.rows,new Set(selectedDynamic),retrievedAt);
      providerRows=normalized.byAddress;
      rejectedRows=normalized.rejectedRows;
      providerReturnedCount=providerRows.size;
      providerStatus=providerReturnedCount===selectedDynamic.length ? "complete" : "partial";
    }
  } else if (resolve) {
    providerStatus=targets.all.length ? "no_provider_lookup_needed" : "no_targets";
  } else if (!targets.all.length) {
    providerStatus="no_targets";
  }

  const addresses=targets.all.map(target=>{
    const fixed=staticRows.get(target.address);
    if (fixed) return {...fixed,roles:target.roles,occurrences:target.occurrences};
    const provider=providerRows.get(target.address);
    if (provider) return {...provider,roles:target.roles,occurrences:target.occurrences};
    const status=providerErrorCode && selectedAddresses.has(target.address) ? "provider_error" :
      resolve && selectedAddresses.has(target.address) ? "not_returned" :
      "not_queried";
    return {
      address:target.address,status,labels:[],classification:"unlabeled",
      infrastructureLike:false,riskTagged:false,roles:target.roles,occurrences:target.occurrences,
    };
  });
  const labeled=addresses.filter(row=>row.status==="labeled");
  const providerLabeled=addresses.filter(row=>row.labels.some(label=>label.source==="helius_wallet_api"));
  const infrastructure=addresses.filter(row=>row.infrastructureLike);
  const exchanges=addresses.filter(row=>row.classification==="centralized_exchange");
  const protocolInfrastructure=addresses.filter(row=>row.classification==="protocol_infrastructure");
  const riskTagged=addresses.filter(row=>row.riskTagged);
  const providerUnlabeled=addresses.filter(row=>row.status==="unlabeled");
  const providerMissing=addresses.filter(row=>row.status==="not_returned");
  const notQueried=addresses.filter(row=>row.status==="not_queried");
  const providerRequested=selectedDynamic.length;
  const addressByAddress=new Map(addresses.map(row=>[row.address,row]));
  const crossDeveloperRoots=[...new Set((report?.crossDeveloperFunding?.sharedSources??[])
    .map(row=>row.root).filter(isSolanaPublicKey))];
  const crossDeveloperRows=crossDeveloperRoots.map(address=>addressByAddress.get(address)??null);
  const crossDeveloperAssessment={
    totalSharedRootCount:Number.isSafeInteger(report?.crossDeveloperFunding?.sharedFundingSourceCount)
      ? Math.max(0,report.crossDeveloperFunding.sharedFundingSourceCount) : crossDeveloperRoots.length,
    displayedSharedRootCount:crossDeveloperRoots.length,
    serviceOrInfrastructureLabelCount:crossDeveloperRows.filter(row=>row?.infrastructureLike).length,
    centralizedExchangeLabelCount:crossDeveloperRows.filter(row=>row?.classification==="centralized_exchange").length,
    protocolInfrastructureLabelCount:crossDeveloperRows.filter(row=>row?.classification==="protocol_infrastructure").length,
    riskTaggedLabelCount:crossDeveloperRows.filter(row=>row?.riskTagged).length,
    otherNamedEntityLabelCount:crossDeveloperRows.filter(row=>row?.classification==="named_entity").length,
    unclassifiedRootCount:crossDeveloperRows.filter(row=>!row || row.status!=="labeled").length,
    notQueriedRootCount:crossDeveloperRows.filter(row=>!row || row.status==="not_queried").length,
  };
  const summary={
    policy:"wallet-label-provenance-v1",
    status:providerStatus,
    provider:resolve ? "Helius Wallet API identity" : null,
    providerDocsUrl:resolve ? HELIUS_DOCS_URL : null,
    registryVersion:registry.schemaVersion,
    registryReviewedAt:registry.reviewedAt,
    targetAddressCount:targets.all.length,
    selectedAddressCount:targets.selected.length,
    providerAddressesRequested:providerRequested,
    providerAddressesReturned:providerReturnedCount,
    providerAddressesLabeled:providerLabeled.length,
    providerAddressesUnlabeled:providerUnlabeled.length,
    providerAddressesNotReturned:providerMissing.length,
    providerRowsRejected:rejectedRows,
    addressesNotQueriedDueToLimit:targets.all.filter(row=>
      !selectedAddresses.has(row.address) && !staticRows.has(row.address)).length,
    staticProgramLabelCount:staticRows.size,
    labeledAddressCount:labeled.length,
    infrastructureLikeAddressCount:infrastructure.length,
    centralizedExchangeAddressCount:exchanges.length,
    protocolInfrastructureAddressCount:protocolInfrastructure.length,
    riskTaggedAddressCount:riskTagged.length,
    requestsMade,
    creditsPerRequest:HELIUS_CREDITS_PER_REQUEST,
    estimatedCredits:requestsMade*HELIUS_CREDITS_PER_REQUEST,
    retrievedAt,
    providerErrorCode,
    crossDeveloperAssessment,
    addresses,
  };
  return {...report,walletLabels:summary};
}

export function walletLabelFor(report,address) {
  return report?.walletLabels?.addresses?.find(row=>row.address===address) ?? null;
}
