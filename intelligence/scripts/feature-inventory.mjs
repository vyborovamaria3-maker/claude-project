import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";

// Inventory the existing manifest instead of maintaining a parallel list of
// metrics. The audited DAG below is intentionally incomplete; unknown
// dependencies are not treated as independent raw observations.
const G="Growth / Quality / Manipulation", C="Cross-platform / Timing", X="X / Twitter", T="Telegram";
const key=(group,label)=>group+"::"+label;
const definitions=[
  [G,"Hype score",[[X,"Acceleration"],[T,"Acceleration"],[X,"Mentions / h"],[T,"Mentions / h"],[X,"Engagement rate"]]],
  [G,"FOMO score",[[G,"Hype score"],[X,"Positive"],[T,"Sentiment"],[T,"Explicit call share"]]],
  [G,"FOMO Pressure",[[G,"FOMO score"]],"alias"],
  [G,"Organic score",[[G,"Paid promotion risk"],[G,"Copy-paste ratio"],[X,"Author diffusion"],[T,"Channels"],[T,"Mentions"]]],
  [G,"Manipulation score",[[G,"Paid promotion risk"],[G,"Coordination score"]]],
  [G,"FOMO Quality",[[G,"Organic score"],[G,"Manipulation score"],[C,"Cross-platform score"],[X,"Author diffusion"],[T,"Channels"],[T,"Mentions"]]],
  [G,"Social risk",[[G,"Manipulation score"],[X,"Bot risk"],[T,"Historical rug rate"],[G,"Organic score"]]],
  [C,"Alpha score",[[C,"Early signal score"],[G,"Organic score"],[G,"Manipulation score"],[C,"Cross-platform score"]]],
  [C,"Social score",[[X,"X score"],[T,"TG score"],[G,"Organic score"],[C,"Cross-platform score"]]],
  [X,"X score",[[X,"Bot risk"],[X,"Author diffusion"],[X,"Engagement"],[X,"Follower quality"]]],
  [T,"TG score",[[T,"Channel score"],[T,"Historical win rate"],[T,"Historical rug rate"],[T,"Channels"],[T,"Explicit call share"]]],
];
export function buildFeatureInventory(manifest){
  if(!manifest||typeof manifest.groups!=="object"||!Number.isSafeInteger(manifest.coreFeatureCount))throw new TypeError("invalid manifest");
  const rows=new Map();
  for(const [group,entry] of Object.entries(manifest.groups)){
    for(const label of entry.labels){
      const id=key(group,label);
      if(rows.has(id))throw new TypeError("duplicate feature: "+id);
      rows.set(id,{id,group,label,provenance:entry.overrides?.[label]??entry.default,
        dependencyStatus:"unreviewed",dependencies:[],predictiveValidation:"not_assessed"});
    }
  }
  for(const [group,label,inputs,kind] of definitions){
    const id=key(group,label),row=rows.get(id);
    if(!row)throw new TypeError("missing formula feature: "+id);
    const dependencies=inputs.map(([g,l])=>key(g,l));
    for(const dep of dependencies)if(!rows.has(dep))throw new TypeError("missing dependency: "+dep);
    row.dependencies=dependencies;
    row.dependencyStatus=kind==="alias"?"exact_alias":"reviewed_partial_ui_dependencies";
  }
  const visit=(id,stack,counts)=>{
    if(stack.has(id))throw new TypeError("feature dependency cycle: "+id);
    const row=rows.get(id);
    if(!row.dependencies.length){counts.set(id,(counts.get(id)??0)+1);return;}
    stack.add(id);for(const dep of row.dependencies)visit(dep,stack,counts);stack.delete(id);
  };
  for(const row of rows.values()){
    const counts=new Map();visit(row.id,new Set(),counts);
    row.repeatedUnresolvedInputs=[...counts].filter(([,n])=>n>1).map(([id,paths])=>({id,paths}));
  }
  return {version:"feature-inventory-v1",sourceManifestVersion:manifest.version,
    declaredCoreFeatureCount:manifest.coreFeatureCount,displayLabelCount:rows.size,
    reviewedDependencyCount:definitions.length,
    limitation:"Partial UI-level dependency audit, not a full formula DAG or proof of statistical independence.",
    features:[...rows.values()]};
}
export function readFeatureInventory(){
  const url=new URL("../../solana-launcher/lib/trade/analysis-feature-provenance.json",import.meta.url);
  return buildFeatureInventory(JSON.parse(readFileSync(url,"utf8")));
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  process.stdout.write(JSON.stringify(readFeatureInventory(),null,2)+"\n");
}
