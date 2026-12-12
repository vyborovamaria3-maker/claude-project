type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Obj : {};
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];

function tweet(v: unknown): Obj {
  const result = obj(v);
  return result.__typename === "TweetWithVisibilityResults" ? obj(result.tweet) : result;
}

const valid = (id: unknown): id is string =>
  typeof id === "string" && /^[1-9][0-9]{0,24}$/.test(id);

// Only top-level items and module items. A quoted tweet can itself be a
// repost, so recursively collecting all nested tweet results is incorrect.
export function directReposts(instructions: unknown[]): Map<string, string> {
  const targets = new Map<string, string>();
  const conflicts = new Set<string>();
  function visit(content: unknown) {
    const source = tweet(obj(obj(content).tweet_results).result);
    const id = source.rest_id;
    if (!valid(id)) return;
    const legacy = obj(source.legacy);
    if (legacy.id_str != null && legacy.id_str !== id) {
      conflicts.add(id);
      return;
    }
    const nested = tweet(obj(legacy.retweeted_status_result).result).rest_id;
    for (const target of [legacy.retweeted_status_id_str, nested]) {
      if (target == null) continue;
      if (!valid(target) || target === id || (targets.has(id) && targets.get(id) !== target)) {
        conflicts.add(id);
        return;
      }
      targets.set(id, target);
    }
  }
  for (const row of instructions) {
    const instruction = obj(row);
    for (const entry of [...list(instruction.entries), instruction.entry]) {
      const content = obj(obj(entry).content);
      visit(content.itemContent);
      for (const item of list(content.items)) visit(obj(obj(item).item).itemContent);
    }
    for (const item of list(instruction.moduleItems)) visit(obj(obj(item).item).itemContent);
  }
  for (const id of conflicts) targets.delete(id);
  return targets;
}
