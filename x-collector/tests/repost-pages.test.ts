import assert from "node:assert/strict";
import { test } from "node:test";
import { XActionsReadEngine } from "../src/xactions/engine";

test("HTTP timeline, list and search attribute only the matching post, preserving cursors", async () => {
  const id = "1900000000000000001", target = "1900000000000000000";
  const instructions = [{type:"TimelineAddEntries",entries:[{content:{itemContent:{
    tweet_results:{result:{rest_id:id,legacy:{retweeted_status_result:{result:{rest_id:target}}}}},
  }}}]}];
  const data = {
    user:{result:{timeline:{instructions}}},
    list:{tweets_timeline:{timeline:{instructions}}},
    search_by_raw_query:{search_timeline:{timeline:{instructions}}},
  };
  const ep = {operationName:"Example",queryId:"test"};
  const engine = new XActionsReadEngine({async graphql(){return {data};}},
    {userByScreenName:ep,userTweets:ep,listTimeline:ep,searchTimeline:ep}, {
      parseUserData:()=>({}), userTimelineInstructions:()=>instructions,
      parseTimelineInstructions:()=>({cursor:"next",tweets:[target,id].map(postId=>({
        id:postId,author:{username:"example"},text:"sample",
      }))}),
    });
  for (const page of [await engine.timelinePage("10"),await engine.listPage("20"),
      await engine.diagnosticSearchPage("sample")]) {
    assert.equal(page.nextCursor,"next");
    assert.equal(page.items[0].repostedPostId,undefined);
    assert.equal(page.items[1].repostedPostId,target);
  }
});
