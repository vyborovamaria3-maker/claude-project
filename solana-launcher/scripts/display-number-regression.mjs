import assert from "node:assert/strict";
import {finiteDisplayNumber,formatDisplayUsd,formatDisplayCount,formatDisplayRate,formatDisplayDate,formatDisplayFixed} from "../lib/trade/display-number.ts";
for (const value of [null,undefined,"","  ",false,true,NaN,Infinity,-Infinity,{},[],"NaN","Infinity","4x","0x20"]) {
 assert.equal(finiteDisplayNumber(value), null);
 assert.equal(formatDisplayUsd(value), "-");
 assert.equal(formatDisplayCount(value), "-");
 assert.equal(formatDisplayRate(value), "-");
 assert.equal(formatDisplayFixed(value), "-");
 assert.equal(formatDisplayDate(value), "-");
}
for (const value of [0,"0"," 0.0 "]) assert.equal(formatDisplayUsd(value),"$0.00");
assert.equal(formatDisplayUsd("0.00001463"),"$0.00001463");
assert.equal(formatDisplayUsd(0.00001463),"$0.00001463");
assert.equal(formatDisplayUsd("14630"),"$14.63K");
assert.equal(formatDisplayUsd(-3),"-");
assert.equal(formatDisplayRate("0.8"),"80.0%");
assert.equal(formatDisplayRate("80",1,true),"80.0%");
assert.equal(formatDisplayFixed("10.5"),"10.50");
assert.equal(formatDisplayDate(Number.MAX_VALUE),"-");
console.log("PASS numeric provider/display guards, valid zero distinct from unknown");
