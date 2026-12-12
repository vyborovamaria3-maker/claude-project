import test from "node:test";
import assert from "node:assert/strict";
import {readFeatureInventory} from "../scripts/feature-inventory.mjs";

test("inventory covers manifest labels without claiming complete dependency validation",()=>{
  const result=readFeatureInventory();
  assert.equal(result.declaredCoreFeatureCount,129);
  assert.ok(result.displayLabelCount>=result.declaredCoreFeatureCount);
  assert.equal(result.features.length,result.displayLabelCount);
  const alias=result.features.find(x=>x.label==="FOMO Pressure");
  assert.equal(alias.dependencyStatus,"exact_alias");
  assert.deepEqual(alias.dependencies,["Growth / Quality / Manipulation::FOMO score"]);
  assert.ok(result.features.some(x=>x.repeatedUnresolvedInputs.length>0));
  assert.ok(result.features.some(x=>x.dependencyStatus==="unreviewed"));
  assert.ok(result.features.every(x=>x.predictiveValidation==="not_assessed"));
});
