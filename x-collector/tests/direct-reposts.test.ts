import { test } from "node:test";
import assert from "node:assert/strict";
import { directReposts } from "../src/xactions/reposts";

const id = "1900000000000000001";
const target = "1900000000000000000";
const item = (dest: unknown) => ({ tweet_results: { result: {
  __typename: "TweetWithVisibilityResults",
  tweet: { rest_id: id, legacy: { retweeted_status_result: { result: { rest_id: dest } } } },
} } });
const entry = (dest: unknown) => ({content:{itemContent:item(dest)}});

test("links by exact wrapper ID across ordinary, replaced and module entries", () => {
  for (const row of [
    {entries:[entry(target)]}, {entry:entry(target)},
    {entries:[{content:{items:[{item:{itemContent:item(target)}}]}}]},
    {moduleItems:[{item:{itemContent:item(target)}}]},
  ]) assert.deepEqual([...directReposts([row])], [[id,target]]);
});

test("quotes, numeric IDs, missing, conflicting and self targets are not repost links", () => {
  const quote = {content:{itemContent:{tweet_results:{result:{
    rest_id:id, quoted_status_result:item(target).tweet_results,
  }}}}};
  for (const entries of [[quote],[entry(123)],[entry(id)],[entry(null)],
      [entry(target),entry("100"),entry(target)]]) {
    assert.equal(directReposts([null, {entries}]).size, 0);
  }
});

test("explicit legacy target is accepted only when identifiers agree", () => {
  const legacy = (value:string) => ({entry:{content:{itemContent:{tweet_results:{result:{
    rest_id:id,legacy:{id_str:id,retweeted_status_id_str:value},
  }}}}}});
  assert.equal(directReposts([legacy(target)]).get(id),target);
  assert.equal(directReposts([legacy("321"),{entry:entry(target)}]).size,0);
});
