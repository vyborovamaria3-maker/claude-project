import { test } from "node:test";
import assert from "node:assert/strict";
import { attachWalletLabels,collectWalletLabelTargets,walletLabelFor } from "../scripts/wallet-labels.mjs";
import { walletHtml } from "../scripts/wallet-html.mjs";
import { parseWalletArgs } from "../scripts/wallet-report.mjs";
import { collectCohort,summarizeWallets } from "../dist/wallet-research.js";

const key=c=>"1".repeat(31)+c;
const mint=key("A"),creator=key("B"),buyer=key("C");
const now=1_700_100_000_000;

function emptyReport() {
  return {
    fundingGraph:{
      externalFunders:[{sender:key("D")}],
      creatorFunders:[{sender:key("E")}],
      relayPaths:[{root:key("F")}],
      multiHopPaths:[{root:key("G")}],
    },
    crossLaunchFunding:{
      recurrentFunders:[{sender:key("H")}],
      recurrentRelayRoots:[{root:key("J")}],
      recurrentMultiHopRoots:[{root:key("K")}],
      recurrentCreatorFunders:[{sender:key("L")}],
    },
    crossDeveloperFunding:{sharedSources:[{root:key("M")}]},
  };
}

test("wallet label targets prioritize observed funding roots and enforce the single-request cap",()=>{
  const report=emptyReport();
  const targets=collectWalletLabelTargets(report,{limit:4});
  assert.equal(targets.all.length,9);
  assert.equal(targets.selected.length,4);
  assert.equal(targets.truncatedCount,5);
  assert.equal(targets.selected[0].address,key("D"));
  assert.ok(targets.all.some(row=>row.address===key("M") &&
    row.roles.includes("cross_developer_shared_root")));
  assert.throws(()=>collectWalletLabelTargets(report,{limit:101}),/invalid_wallet_label_limit/);
});

test("official Solana program IDs are labeled offline without making provider calls",async()=>{
  const report={fundingGraph:{externalFunders:[{sender:"11111111111111111111111111111111"}]}};
  let calls=0;
  const result=await attachWalletLabels(report,{fetchImpl:async()=>{calls++;throw Error("unexpected_network");},now});
  assert.equal(calls,0);
  assert.equal(result.walletLabels.status,"not_requested");
  assert.equal(result.walletLabels.staticProgramLabelCount,1);
  assert.equal(result.walletLabels.labeledAddressCount,1);
  const row=walletLabelFor(result,"11111111111111111111111111111111");
  assert.equal(row.labels[0].name,"System Program");
  assert.equal(row.labels[0].source,"solana_official_docs");
  assert.equal(row.classification,"protocol_infrastructure");
  assert.equal(row.infrastructureLike,true);
});

test("Helius batch identity enriches exchange and unknown rows with provenance and bounded credit metadata",async()=>{
  const a=key("N"),b=key("P");
  const report={
    fundingGraph:{externalFunders:[{sender:a},{sender:b}]},
    crossDeveloperFunding:{sharedFundingSourceCount:5,sharedSources:[{root:a},{root:b}]},
  };
  let request;
  const result=await attachWalletLabels(report,{
    resolve:true,apiKey:"test-secret",now,
    fetchImpl:async(url,options)=>{
      request={url,options};
      return {ok:true,status:200,json:async()=>({data:[
        {address:a,type:"exchange",name:"Binance 1\u001b[31m",category:"Centralized Exchange",tags:["Centralized Exchange"]},
        {address:b,type:"unknown"},
      ]})};
    },
  });
  assert.equal(request.url,"https://api.helius.xyz/v1/wallet/batch-identity");
  assert.equal(request.options.method,"POST");
  assert.equal(request.options.redirect,"error");
  assert.equal(request.options.headers["X-Api-Key"],"test-secret");
  assert.equal(request.url.includes("test-secret"),false);
  assert.deepEqual(JSON.parse(request.options.body),{addresses:[a,b]});
  assert.equal(result.walletLabels.status,"complete");
  assert.equal(result.walletLabels.providerAddressesRequested,2);
  assert.equal(result.walletLabels.providerAddressesReturned,2);
  assert.equal(result.walletLabels.providerAddressesLabeled,1);
  assert.equal(result.walletLabels.providerAddressesUnlabeled,1);
  assert.equal(result.walletLabels.estimatedCredits,100);
  assert.equal(result.walletLabels.requestsMade,1);
  assert.equal(result.walletLabels.crossDeveloperAssessment.totalSharedRootCount,5);
  assert.equal(result.walletLabels.crossDeveloperAssessment.displayedSharedRootCount,2);
  assert.equal(result.walletLabels.crossDeveloperAssessment.serviceOrInfrastructureLabelCount,1);
  assert.equal(result.walletLabels.crossDeveloperAssessment.centralizedExchangeLabelCount,1);
  assert.equal(result.walletLabels.crossDeveloperAssessment.unclassifiedRootCount,1);
  const exchange=walletLabelFor(result,a);
  assert.equal(exchange.classification,"centralized_exchange");
  assert.equal(exchange.infrastructureLike,true);
  assert.equal(exchange.labels[0].source,"helius_wallet_api");
  assert.equal(exchange.labels[0].evidenceClass,"provider_identity");
  assert.doesNotMatch(exchange.labels[0].name,/\u001b|[\u0000-\u001f]/);
  assert.equal(walletLabelFor(result,b).status,"unlabeled");
  assert.equal(walletLabelFor(result,b).infrastructureLike,false);
});

test("Helius identity response cannot relabel an unrequested or duplicate address",async()=>{
  const a=key("Q"),b=key("R"),other=key("S");
  const result=await attachWalletLabels({fundingGraph:{externalFunders:[{sender:a},{sender:b}]}},{
    resolve:true,apiKey:"test-secret",now,
    fetchImpl:async()=>({ok:true,status:200,json:async()=>({data:[
      {address:a,type:"program",name:"Known Program",category:"Infrastructure"},
      {address:other,type:"exchange",name:"Unrequested Exchange"},
      {address:a,type:"exchange",name:"Conflicting duplicate"},
    ]})}),
  });
  assert.equal(result.walletLabels.providerRowsRejected,2);
  assert.equal(result.walletLabels.providerAddressesReturned,1);
  assert.equal(walletLabelFor(result,a).labels[0].name,"Known Program");
  assert.equal(walletLabelFor(result,b).status,"not_returned");
  assert.equal(walletLabelFor(result,b).labels.length,0);
});

test("provider failures remain explicit and do not turn missing labels into known identities",async()=>{
  const a=key("T");
  const result=await attachWalletLabels({fundingGraph:{externalFunders:[{sender:a}]}},{
    resolve:true,apiKey:"test-secret",now,
    fetchImpl:async()=>({ok:false,status:429}),
  });
  assert.equal(result.walletLabels.status,"provider_error");
  assert.equal(result.walletLabels.providerErrorCode,"http_429");
  assert.equal(walletLabelFor(result,a).status,"provider_error");
  assert.equal(walletLabelFor(result,a).labels.length,0);
  await assert.rejects(()=>attachWalletLabels({fundingGraph:{externalFunders:[{sender:a}]}},{
    resolve:true,now,fetchImpl:async()=>({ok:true,json:async()=>({data:[]})}),
  }),/missing_helius_wallet_api_key/);
});

test("wallet report CLI requires explicit provider opt-in and validates the lookup budget",()=>{
  const args=parseWalletArgs(["--mint",mint,"--resolve-wallet-labels","--wallet-label-limit","75"]);
  assert.equal(args.resolveWalletLabels,true);
  assert.equal(args.walletLabelLimit,75);
  assert.throws(()=>parseWalletArgs(["--mint",mint,"--wallet-label-limit","75"]),
    /wallet_label_limit_requires_resolution/);
  assert.throws(()=>parseWalletArgs(["--mint",mint,"--resolve-wallet-labels","--wallet-label-limit","101"]),
    /invalid_wallet_label_limit/);
});

test("HTML shows source labels beside shared roots and escapes provider-supplied names",()=>{
  const cohort=collectCohort([{creator,created:1_700_000_000,origin:"dev_tokens"}],[],1_700_100_000);
  const base=summarizeWallets(mint,1_700_100_000,cohort,[],[],[],20);
  const root=key("V");
  const label="<img src=x onerror=alert(1)>";
  const rootSummary={root,creatorCount:2,launchCount:3,currentDeveloperIncluded:true,evidenceTypes:[],creators:[]};
  const report={
    ...base,
    crossDeveloperFunding:{
      status:"connections_observed",otherDeveloperCount:1,sharedFundingSourceCount:1,
      currentDeveloperSharedFundingSourceCount:1,currentDeveloperConnectedCreatorCount:1,
      sharedMultiHopRootCount:0,fundingEvidenceCoveragePct:100,launchesExamined:1,
      launchesWithFundingEvidence:1,launchesFundingUnavailable:0,launchesTruncated:false,
      truncatedLaunchCount:0,walletProjectionCoveragePct:100,
      currentDeveloperSharedSources:[rootSummary],currentDeveloperCreatorPairs:[],
      sharedSources:[rootSummary],
    },
    walletLabels:{
      status:"complete",targetAddressCount:1,selectedAddressCount:1,providerAddressesRequested:1,
      providerAddressesReturned:1,providerAddressesLabeled:1,providerAddressesUnlabeled:0,
      providerAddressesNotReturned:0,providerRowsRejected:0,addressesNotQueriedDueToLimit:0,
      staticProgramLabelCount:0,labeledAddressCount:1,infrastructureLikeAddressCount:1,
      centralizedExchangeAddressCount:1,protocolInfrastructureAddressCount:0,riskTaggedAddressCount:0,
      requestsMade:1,creditsPerRequest:100,estimatedCredits:100,retrievedAt:new Date(now).toISOString(),
      provider:"Helius Wallet API identity",addresses:[{
        address:root,status:"labeled",classification:"centralized_exchange",infrastructureLike:true,
        riskTagged:false,roles:["cross_developer_shared_root"],occurrences:1,
        labels:[{name:label,type:"exchange",category:"Centralized Exchange",tags:["Centralized Exchange"],
          source:"helius_wallet_api",retrievedAt:new Date(now).toISOString()}],
      }],
    },
  };
  const html=walletHtml(report);
  assert.ok(html.includes("Происхождение адресов-источников"));
  assert.ok(html.includes("Helius Wallet API identity"));
  assert.ok(html.includes("централизованная биржа"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.equal(html.includes(label),false);
  assert.ok(html.includes("не доказательство владельца"));
  assert.doesNotMatch(html,/<script|https?:\/\//i);
});

test("three-hop roots retain both roles and take only one label slot",()=>{
  const address=key("N");
  const result=collectWalletLabelTargets({
    fundingGraph:{threeHopPaths:[{root:address}]},
    crossLaunchFunding:{recurrentThreeHopRoots:[{root:address}]},
  });
  assert.equal(result.selected.length,1);
  assert.deepEqual(result.selected[0].roles,["cross_launch_three_hop_root","current_three_hop_root"]);
});
