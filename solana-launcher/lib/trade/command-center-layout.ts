/** Local presentation state, never a cache of analysis or identity. */
export const BLOCKS = ["chart", "blockchain", "twitter", "telegram", "kols", "timeline"] as const;
export type Block = typeof BLOCKS[number];
export const STORAGE_KEY = "potapoff.trade.overview.layout.v1";
export type Layout = { v: 1; order: Block[]; hidden: Block[]; collapsed: Block[] };
export type Change = { type: "reset" } | { type: "hide" | "collapse"; id: Block } | { type: "move"; id: Block; by: -1 | 1 };
export const defaultLayout = (): Layout => ({ v: 1, order: [...BLOCKS], hidden: [], collapsed: [] });
const ids = (v: unknown): v is Block[] => Array.isArray(v) && v.length <= BLOCKS.length &&
  v.every(x => BLOCKS.includes(x)) && new Set(v).size === v.length;
export function parseLayout(raw: string | null): Layout {
  if (!raw || raw.length > 1024) return defaultLayout();
  try {
    const p = JSON.parse(raw);
    if (!p || p.v !== 1 || !ids(p.order) || p.order.length !== BLOCKS.length || !ids(p.hidden) || !ids(p.collapsed)) return defaultLayout();
    return { v: 1, order: [...p.order], hidden: [...p.hidden], collapsed: [...p.collapsed] };
  } catch { return defaultLayout(); }
}
export function changeLayout(p: Layout, action: Change): Layout {
  if (action.type === "reset") return defaultLayout();
  if (action.type === "move") {
    const order = [...p.order], i = order.indexOf(action.id), j = i + action.by;
    if (i < 0 || j < 0 || j >= order.length) return p;
    [order[i], order[j]] = [order[j], order[i]];
    return { ...p, order };
  }
  const key = action.type === "hide" ? "hidden" : "collapsed";
  return { ...p, [key]: p[key].includes(action.id) ? p[key].filter(x => x !== action.id) : [...p[key], action.id] };
}
export function readLayout(storage: Pick<Storage, "getItem"> | null): Layout {
  try { return parseLayout(storage?.getItem(STORAGE_KEY) ?? null); } catch { return defaultLayout(); }
}
export function writeLayout(storage: Pick<Storage, "setItem"> | null, layout: Layout): void {
  try { storage?.setItem(STORAGE_KEY, JSON.stringify(layout)); } catch { /* private mode / disk full: still works in this view */ }
}
